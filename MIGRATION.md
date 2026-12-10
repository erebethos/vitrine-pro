# Portfolio conservé pour migration

Le site public sur Job & Judith est retiré. Cette branche conserve intégralement les pages FR/EN, les scripts, les tests, les images, les PDF et les démonstrations du dernier portfolio publié.

## Reprendre le site

```sh
git clone --branch portfolio-ready-to-migrate-2026-12-10 https://github.com/erebethos/vitrine-pro.git
cd vitrine-pro
SITE_ORIGIN=https://nouveau-domaine.example npm run build
npm test
SITE_ORIGIN=https://nouveau-domaine.example npm run check
```

Node.js 20+ suffit ; aucune dépendance npm n’est nécessaire. Le dossier `dist/` contient le site statique à publier. `SITE_ORIGIN` doit être une origine HTTPS sans chemin : le générateur l’applique aux URL canoniques et aux liens de langue.

## Avant une nouvelle publication

- Choisir une nouvelle adresse indépendante de Job & Judith et mettre à jour `site.config.mjs`.
- Mettre à jour dans les PDF les liens vers l’ancien domaine, ainsi que tout autre document dont les coordonnées auraient évolué.
- Créer un nouveau déploiement pour le nouvel hébergeur. Le workflow o2switch de l’ancienne adresse est supprimé de cette branche pour éviter une republication accidentelle.
- Vérifier les liens FR/EN, les images, les téléchargements, les fiches projets et les outils interactifs.

Le commit d’origine est `77c8aeff474db4782ac8a78a178d26621c0ae785`. Les pages ont été générées, les 12 tests et les vérifications statiques exécutés avant le retrait. Le retrait de l’hébergement ne supprime pas cette sauvegarde Git.

Ne pas fusionner cette branche vers `refonte-pro-2026` : cette dernière gère exclusivement le retrait et la vérification de l’ancienne adresse.
