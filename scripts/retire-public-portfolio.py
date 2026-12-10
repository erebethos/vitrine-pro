"""Withdraw only the verified portfolio webroot; audit other Job & Judith roots."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import unicodedata
import zlib

HOSTING_INVENTORY = None
MARKER = '# portfolio-withdrawn'
HTACCESS = '''# portfolio-withdrawn
Options -Indexes
RewriteEngine On
RewriteRule ^\\.well-known/(?:acme-challenge|pki-validation)/ - [L]
RewriteRule ^ - [G,L]
ErrorDocument 410 "Cette ressource a ete retiree."
<IfModule mod_headers.c>
  Header always set X-Robots-Tag "noindex, nofollow, noarchive"
  Header always set Cache-Control "no-store, max-age=0"
</IfModule>
'''
PAGE = '<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><title>Ressource retiree</title><p>Cette ressource a ete retiree.</p></html>\n'
ROBOTS = 'User-agent: *\nAllow: /\n'
EXTENSIONS = {'.html', '.htm', '.css', '.js', '.mjs', '.json', '.xml', '.txt', '.svg', '.pdf', '.jpg', '.jpeg', '.png', '.webp', '.ico', '.md', '.webmanifest'}
SKIP = {'.git', '.venv', 'venv', 'node_modules', '__pycache__', 'logs', 'tmp'}


def normalized(data):
    text = data.decode('utf-8', 'ignore')
    return ''.join(c for c in unicodedata.normalize('NFKD', text) if not unicodedata.combining(c)).lower()


def identity_matches(data, filename=''):
    candidates = [data]
    if data.startswith(b'%PDF-'):
        for stream in re.findall(rb'stream\r?\n(.*?)\r?\nendstream', data, re.S):
            try:
                obj = zlib.decompressobj()
                expanded = obj.decompress(stream, 8_000_000)
            except zlib.error:
                continue
            candidates.append(expanded)
    text = normalized(filename.encode()) + '\n' + '\n'.join(normalized(x) for x in candidates)
    rules = {
        'name': r'gennaro|francois',
        'email': r'francoisdegennaro@gmail\.com|francois\.degennaro@mailbox\.org|erebos\.ethos@mailbox\.org',
        'personal-profile': r'erebethos|linkedin\.com/in/fran|8d5ce9d3-778d-4cd7-ad94-d92cddac642f',
    }
    return [label for label, pattern in rules.items() if re.search(pattern, text)]


def discover_roots(home):
    payload = HOSTING_INVENTORY
    if not isinstance(payload, dict):
        raise RuntimeError('Hosting inventory must be supplied by the authenticated cPanel API')
    result = payload.get('result', payload)
    if result.get('status') != 1:
        raise RuntimeError('cPanel domain inventory was not confirmed')
    roots = {}
    def visit(value):
        if isinstance(value, dict):
            docroot = value.get('documentroot') or value.get('document_root')
            names = ' '.join(str(value.get(key, '')) for key in ['servername', 'domain', 'serveralias', 'name'])
            if isinstance(docroot, str):
                path = Path(docroot)
                if path.is_absolute() and home in path.resolve().parents:
                    roots[str(path.resolve())] = sorted(set(re.findall(r'(?:[\w-]+\.)*jobandjudith\.com', names)))
            for child in value.values():
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)
    visit(result.get('data'))
    if not roots:
        raise RuntimeError('No verified document roots returned by cPanel')
    return roots


def withdraw(home, destination, backup, webroots):
    home = home.resolve()
    if destination.is_symlink() or destination.resolve() != destination or destination.name != 'portfolio.jobandjudith.com' or home not in destination.parents:
        raise ValueError('Refusing an unverified portfolio path')
    try:
        backup.relative_to(home / '.portfolio-withdrawals')
    except ValueError:
        raise ValueError('Refusing an unsafe backup path')
    if backup.resolve() != backup or home not in backup.parents:
        raise ValueError('Refusing an unsafe backup path')
    for root in webroots:
        if backup == root or root in backup.parents:
            raise ValueError('Backup would be publicly served')
    if destination not in webroots:
        raise ValueError('Portfolio path is absent from the domain inventory')
    backup.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(backup, 0o700)
    archive = backup / 'portfolio'
    archive.mkdir(mode=0o700, exist_ok=True)
    destination.mkdir(exist_ok=True)
    htaccess = destination / '.htaccess'
    if htaccess.exists() and MARKER not in htaccess.read_text(errors='replace'):
        original = archive / '.htaccess'
        if original.exists():
            raise ValueError('Existing original server configuration would be overwritten')
        shutil.copy2(htaccess, original)
    # Block old URLs before moving any file; write atomically.
    temporary = destination / '.htaccess.withdrawal-tmp'
    temporary.write_text(HTACCESS)
    temporary.replace(htaccess)
    moved = 0
    for child in list(destination.iterdir()):
        if child.name in {'.htaccess', '.well-known'}:
            continue
        if not child.is_symlink() and child.name == 'index.html' and child.read_text(errors='replace') == PAGE:
            continue
        if not child.is_symlink() and child.name == 'robots.txt' and child.read_text(errors='replace') == ROBOTS:
            continue
        target = archive / child.name
        if target.exists() or target.is_symlink():
            raise ValueError('An archived file would be overwritten')
        shutil.move(str(child), str(target))
        moved += 1
    (destination / 'index.html').write_text(PAGE)
    (destination / 'robots.txt').write_text(ROBOTS)
    return moved


def audit_root(root, known_hashes):
    matches = []
    checked = 0
    skipped = 0
    for directory, subdirs, files in os.walk(root, followlinks=False):
        subdirs[:] = [name for name in subdirs if name not in SKIP and not (Path(directory) / name).is_symlink()]
        for name in files:
            path = Path(directory) / name
            if path.is_symlink() or path.suffix.lower() not in EXTENSIONS:
                continue
            if path.stat().st_size > 12_000_000:
                skipped += 1
                continue
            data = path.read_bytes()
            checked += 1
            labels = identity_matches(data, str(path.relative_to(root)))
            if hashlib.sha256(data).hexdigest() in known_hashes:
                labels.append('portfolio-asset')
            if labels:
                matches.append({'path': str(path.relative_to(root)), 'matches': sorted(set(labels))})
    return {'checked': checked, 'skipped_large': skipped, 'matches': matches}


def passenger_static_mounts(root, home):
    configuration = root / '.htaccess'
    if not configuration.is_file():
        return []
    text = configuration.read_text(errors='replace')
    match = re.search(r'^\s*PassengerAppRoot\s+["\x27]?([^"\x27\r\n]+?)["\x27]?\s*$', text, re.M | re.I)
    if not match:
        return []
    application = Path(match.group(1).strip()).resolve()
    if home not in application.parents:
        raise ValueError('Application root is outside the account')
    static = application / 'staticfiles'
    return [static] if static.is_dir() else []


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--destination', required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--known-hashes', default='')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-f0-9]{40}', args.revision):
        raise ValueError('Invalid revision')
    home = Path.home().resolve()
    roots = discover_roots(home)
    destination = Path(args.destination)
    backup = home / '.portfolio-withdrawals' / args.revision
    moved = withdraw(home, destination, backup, [Path(x) for x in roots])
    report = {'portfolio_withdrawn': True, 'moved_entries': moved, 'audits': []}
    for path, domains in roots.items():
        if domains:
            report['audits'].append({'domains': domains, **audit_root(Path(path), set(args.known_hashes.split(',')))})
            for mount in passenger_static_mounts(Path(path), home):
                report['audits'].append({'domains': domains, 'mount': '/static/', **audit_root(mount, set(args.known_hashes.split(',')))})
    if not any('jobandjudith.com' in item['domains'] for item in report['audits']):
        report['main_domain_inventory_missing'] = True
    (backup / 'audit.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    main()
