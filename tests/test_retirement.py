import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('retirement', Path(__file__).resolve().parents[1] / 'scripts/retire-public-portfolio.py')
retirement = importlib.util.module_from_spec(spec)
spec.loader.exec_module(retirement)


class RetirementTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name).resolve() / 'account'
        self.root = self.home / 'portfolio.jobandjudith.com'
        self.root.mkdir(parents=True)
        self.main = self.home / 'public_html'
        self.main.mkdir()
        self.backup = self.home / '.portfolio-withdrawals' / ('a' * 40)

    def tearDown(self):
        self.temp.cleanup()

    def test_withdrawal_preserves_files_off_webroot_and_is_repeatable(self):
        (self.root / 'index.html').write_text('personal portfolio')
        (self.root / '.htaccess').write_text('old server configuration')
        (self.root / 'assets').mkdir()
        (self.root / 'assets/cv.pdf').write_bytes(b'%PDF-private-content')
        (self.main / 'index.html').write_text('Job & Judith')
        (self.root / '.well-known').mkdir()
        (self.root / '.well-known/token').write_text('certificate validation')
        retirement.withdraw(self.home, self.root, self.backup, [self.root, self.main])
        self.assertEqual((self.backup / 'portfolio/index.html').read_text(), 'personal portfolio')
        self.assertEqual((self.backup / 'portfolio/assets/cv.pdf').read_bytes(), b'%PDF-private-content')
        self.assertEqual((self.backup / 'portfolio/.htaccess').read_text(), 'old server configuration')
        self.assertFalse((self.root / 'assets').exists())
        self.assertIn('[G,L]', (self.root / '.htaccess').read_text())
        self.assertEqual((self.main / 'index.html').read_text(), 'Job & Judith')
        self.assertEqual(retirement.withdraw(self.home, self.root, self.backup, [self.root, self.main]), 0)
        self.assertEqual((self.root / '.well-known/token').read_text(), 'certificate validation')

    def test_unrelated_or_public_backup_paths_are_rejected(self):
        for destination, backup, roots in [
            (self.main, self.backup, [self.main]),
            (self.root, self.root / 'backup', [self.root]),
            (self.root, self.backup, [self.main]),
        ]:
            with self.assertRaises(ValueError):
                retirement.withdraw(self.home, destination, backup, roots)
        self.assertFalse((self.root / '.htaccess').exists())

    def test_identity_audit_detects_names_links_and_asset_copies(self):
        (self.main / 'old.html').write_text('François de Gennaro https://github.com/erebethos')
        (self.main / 'safe.html').write_text('Job & Judith')
        (self.main / 'assets').mkdir()
        portrait = b'known portrait bytes'
        (self.main / 'assets/photo.png').write_bytes(portrait)
        digest = retirement.hashlib.sha256(portrait).hexdigest()
        report = retirement.audit_root(self.main, {digest})
        self.assertEqual({x['path'] for x in report['matches']}, {'old.html', 'assets/photo.png'})

    def test_passenger_static_files_are_audited_outside_document_root(self):
        application = self.home / 'application'
        static = application / 'staticfiles'
        static.mkdir(parents=True)
        (self.main / '.htaccess').write_text('PassengerAppRoot "' + str(application) + '"\n')
        self.assertEqual(retirement.passenger_static_mounts(self.main, self.home), [static])


if __name__ == '__main__':
    unittest.main()
