import base64
import json
import os
import pathlib
import shutil

p = json.loads(PAYLOAD)
target = pathlib.Path(p['target'])
home = pathlib.Path.home().resolve()
if target.parent != home or target.name != p['hostname'] or target.is_symlink() or target.resolve() != target:
    raise SystemExit('Isolated target check failed.')
target.mkdir(exist_ok=True)
marker = target / '.static-site-owner'
if marker.exists():
    if marker.read_text() != p['hostname']:
        raise SystemExit('Ownership check failed.')
else:
    unexpected = [x.name for x in target.iterdir() if x.name not in ('.well-known', 'cgi-bin')]
    if unexpected:
        raise SystemExit('New document root is not empty. Refusing to overwrite.')
if p.get('httpsOnly'):
    config = target / '.htaccess'
    text = config.read_text()
    if '# verified-https-only' not in text:
        text = '# verified-https-only\nRewriteEngine On\nRewriteCond %{HTTPS} !=on\nRewriteCond %{REQUEST_URI} !^/\\.well-known/\nRewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]\n' + text
        config.write_text(text)
else:
    backup = home / '.static-site-backups' / p['revision'] / p['hostname']
    for root in p['webroots']:
        resolved = str(pathlib.Path(root).resolve()).rstrip('/') + '/'
        if str(backup.resolve()).startswith(resolved):
            raise SystemExit('Backup overlaps a public document root.')
    backup.mkdir(mode=0o700,parents=True,exist_ok=True)
    os.chmod(str(backup.parent.parent),0o700)
    for name, encoded in p['files'].items():
        parts=pathlib.PurePosixPath(name).parts
        if not parts or name.startswith('/') or '..' in parts or any(part.startswith('.') for part in parts if part != '.htaccess'):
            raise SystemExit('Unsafe release path.')
        destination=target.joinpath(*parts)
        if destination.is_symlink() or any(parent.is_symlink() for parent in destination.parents):
            raise SystemExit('Symlink in release path.')
        destination.parent.mkdir(parents=True,exist_ok=True)
        if destination.exists():
            saved=backup.joinpath(*parts)
            if not saved.exists():
                saved.parent.mkdir(parents=True,exist_ok=True)
                shutil.copy2(str(destination),str(saved))
        content=base64.b64decode(encoded,validate=True)
        if len(content)>2*1024*1024:
            raise SystemExit('Static file exceeds limit.')
        temporary=destination.with_name(destination.name+'.release-tmp')
        temporary.write_bytes(content)
        os.chmod(str(temporary),0o644)
        os.replace(str(temporary),str(destination))
    marker.write_text(p['hostname'])
    os.chmod(str(marker),0o600)
    # Never serve the deployment marker, even if a host overrides dotfile defaults.
    config=target/'.htaccess'
    text=config.read_text()
    text+='\n<Files ".static-site-owner">\nRequire all denied\n</Files>\n'
    config.write_text(text)
print('Static release verified on isolated document root.')
if not p.get('httpsOnly'):
    # Metadata only; keep report contents and visitor data behind hosting authentication.
    candidates=[]
    for folder in (home/'tmp'/'awstats',home/'tmp'/'webalizer'):
        if folder.is_dir():
            candidates.extend(x for x in folder.rglob('*') if p['hostname'] in x.name and x.is_file())
    print('Private report configuration present:',any(x.suffix=='.conf' for x in candidates))
    print('Private report data present:',any(x.suffix=='.txt' for x in candidates))
    module=pathlib.Path('/usr/local/cpanel/Cpanel/API/StatsManager.pm')
    if module.is_file():
        import re
        source=module.read_text()
        for method in ('get_configuration','save_configuration'):
            match=re.search(r'^sub '+method+r'\s*\{(.*?)(?=^sub |\Z)',source,re.M|re.S)
            if match:
                names=sorted(set(re.findall(r"(?:get|_get|required)\(\s*['\"]([a-zA-Z0-9_]+)['\"]",match.group(1))))
                print('Statistics configuration method:',method,'; parameter names:',','.join(names))
