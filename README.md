# Portfolio retiré de Job & Judith

L’ancienne adresse publique renvoie HTTP 410 avec une directive de désindexation. Les fichiers personnels sont déplacés hors des racines web, dans une sauvegarde privée sur l’hébergement.

## Version à migrer

La branche [`portfolio-ready-to-migrate-2026-12-10`](https://github.com/erebethos/vitrine-pro/tree/portfolio-ready-to-migrate-2026-12-10) conserve le portfolio complet et le fichier `MIGRATION.md`. Son workflow de publication vers l’ancienne adresse est désactivé.

## Cette branche

`refonte-pro-2026` gère uniquement le retrait de l’ancienne publication. Le script de déploiement refuse désormais toute publication normale. Il vérifie le dossier dédié, archive son contenu hors des racines web, renvoie 410 sur toutes les anciennes URL et contrôle l’accessibilité de Job & Judith.

Le retrait comprend un inventaire cPanel des racines web et un audit des fichiers des domaines Job & Judith. Les rapports restent dans la sauvegarde privée du serveur. Aucun secret n’est ajouté au dépôt.

Les pages et ressources présentes ici sont des sources Git, pas des fichiers publiés. Les futurs travaux de migration doivent partir de la branche dédiée, jamais réactiver l’ancienne publication.
