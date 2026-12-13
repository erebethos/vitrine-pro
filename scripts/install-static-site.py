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
auth_file = None
if 'stats/.htaccess' in p['files']:
    import re
    private = home / '.static-site-private' / p['hostname']
    auth_root = home / '.static-site-auth' / p['hostname']
    for folder in (private, auth_root):
        if folder.is_symlink() or folder.parent.is_symlink():
            raise SystemExit('Private directory must not be a symlink.')
        for root in p['webroots']:
            public = pathlib.Path(root).resolve()
            if folder == public or public in folder.resolve().parents:
                raise SystemExit('Private directory overlaps a public document root.')
    private.parent.mkdir(mode=0o700,exist_ok=True)
    private.mkdir(mode=0o700,exist_ok=True)
    os.chmod(str(private.parent),0o700)
    os.chmod(str(private),0o700)
    # Apache must traverse the auth directory to read the bcrypt verifier.
    # Visit data lives separately in the owner-only directory above.
    auth_root.parent.mkdir(mode=0o711,exist_ok=True)
    auth_root.mkdir(mode=0o711,exist_ok=True)
    auth_file = auth_root / 'passwd'
    if auth_file.is_symlink():
        raise SystemExit('Invalid authentication file.')
    auth_line = p.get('privateConfig',{}).get('statsAuthLine')
    if auth_line is not None:
        if not re.fullmatch(r'clipo:\$2[by]\$12\$[./A-Za-z0-9]{53}\n',auth_line):
            raise SystemExit('Invalid private authentication verifier.')
        if auth_file.exists() and auth_file.read_text() != auth_line:
            raise SystemExit('Existing private access differs; explicit rotation is required.')
        if not auth_file.exists():
            auth_file.write_text(auth_line)
            os.chmod(str(auth_file),0o644)
    if not auth_file.is_file():
        raise SystemExit('Private authentication needs provisioning before publication.')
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
    for name, encoded in sorted(p['files'].items(),key=lambda item:(0 if item[0].endswith('.htaccess') else 1,item[0])):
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
        if auth_file is not None:
            content=content.replace(b'__PRIVATE_STATS_AUTH_FILE__',str(auth_file).encode('utf-8'))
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
if auth_file is not None and not p.get('httpsOnly'):
    import subprocess,tempfile
    php=shutil.which('php')
    if not php:
        raise SystemExit('PHP runtime is required for the private counter.')
    for name in ('counter.php','visit.php','stats/index.php'):
        result=subprocess.run([php,'-l',str(target/name)],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        if result.returncode:
            raise SystemExit('PHP syntax validation failed.')
    with tempfile.TemporaryDirectory(dir=str(private),prefix='self-test-') as testing:
        test_file=str(pathlib.Path(testing)/'views.json')
        code="require "+json.dumps(str(target/'counter.php'))+"; clipo_count('fr'); clipo_count('es'); $d=clipo_count(); if($d['total']!==2)exit(1); echo 'Private counter self-test passed.';"
        environment=dict(os.environ,CLIPO_COUNTER_TEST_FILE=test_file)
        result=subprocess.run([php,'-r',code],env=environment,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
        if result.returncode or b'self-test passed' not in result.stdout:
            raise SystemExit('Private counter self-test failed.')
        print('Private counter self-test passed.')
print('Static release verified on isolated document root.')
