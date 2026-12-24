# AGRI MANAGER v2.0

Application web progressive (PWA) **hors ligne** de gestion commerciale agricole (achats, ventes, stocks, dépenses, contacts, créances, factures PDF et rapports).

> Aucune étape de build n'est requise : l'application fonctionne en HTML/CSS/JS pur, avec zéro dépendance externe.

## Points forts de la v2.0

- **Calculs fiables (CMP chronologique mobile)** : les achats ultérieurs ne faussent plus la marge des ventes passées.
- **Catalogue de produits & unités** personnalisable (`kg`, `tonne`, `sac 50kg`, `sac 100kg`, `L`, `unité`) avec alertes de stock bas.
- **Paiements partiels & recouvrement** : historique des versements sur les ventes (créances clients) **et** les achats (dettes fournisseurs), adapté au Togo (Espèces, TMoney/Mixx, Flooz, Virement, Chèque).
- **Dépenses / Charges générales** intégrées dans le calcul du résultat net.
- **Factures PDF sans popup** : aperçu intégré, impression A4 propre, cachet de statut (`PAYÉE` / `PARTIELLE` / `IMPAYÉE`), NIF/RCCM et partage direct par WhatsApp.
- **Contacts intelligents** : autocomplétion dans les formulaires, soldes clients/fournisseurs, liens directs Téléphone et WhatsApp.
- **Rapports filtrables** par période + performance par produit + exports CSV protégés (Journal & Stocks).
- **Mode sombre & clair**, navigation mobile 5 onglets + menu « Plus », toasts non bloquants.
- **PWA installable sur Android & iOS** : vraies icônes `192×192`, `512×512`, `maskable`, raccourcis et Service Worker v2.
- **Opérateurs locaux avec PIN** & **prêt pour le cloud** (`supabase-schema.sql`).
- **Migration automatique v1 → v2** lors de la restauration d'une sauvegarde JSON `AGRI MANAGER v1.0`.

Voir [AUDIT.md](AUDIT.md) pour le détail complet des corrections de bugs et de sécurité.

## Lancer en local

```bash
# Avec Python
python3 -m http.server 8080

# Ou avec Node
npx serve .
```

Puis ouvrez `http://localhost:8080`. Dans **Paramètres → Charger données démo**, vous pouvez injecter un jeu d'essai réaliste (Soja, Maïs, Riz, créances, dépenses) pour tester toutes les fonctions.

## Installation PWA sur Android

1. Déployez le dossier sur un hébergement HTTPS (Vercel, Netlify ou GitHub Pages).
2. Ouvrez l'adresse dans **Chrome** sur Android.
3. Appuyez sur le menu `⋮` → **Ajouter à l'écran d'accueil** / **Installer l'application**.
4. Ouvrez l'application une première fois avec Internet : le Service Worker met en cache l'interface et les icônes pour un usage hors ligne complet.

## Déploiement

### Vercel
1. Poussez ce dossier dans un dépôt GitHub (ou utilisez `npx vercel --prod`).
2. Le fichier `vercel.json` applique automatiquement les en-têtes de sécurité et le contrôle de cache PWA (`/sw.js`, `/manifest.json`, `/icons/*`).

### Netlify
1. Glissez-déposez le dossier sur [app.netlify.com/drop](https://app.netlify.com/drop) ou connectez votre dépôt GitHub.
2. `netlify.toml` configure la publication (`.`) et les en-têtes HTTP de sécurité.

### GitHub Pages
1. Créez un dépôt GitHub et poussez les fichiers :
   ```bash
   git init
   git add .
   git commit -m "AGRI MANAGER v2.0"
   git branch -M main
   git remote add origin https://github.com/<VOTRE_COMPTE>/agri-manager.git
   git push -u origin main
   ```
2. Dans **Settings → Pages**, choisissez la branche `main` et le dossier `/ (root)`.

## Passage en multi-utilisateur Cloud (optionnel)

Par défaut, les données restent enregistrées dans le navigateur (`localStorage`). Le code PIN local sert uniquement à identifier l'opérateur et verrouiller l'écran sur un appareil partagé.

Pour une vraie synchronisation multi-appareils avec comptes utilisateurs sécurisés :
1. Créez un projet gratuit sur [Supabase](https://supabase.com).
2. Exécutez `supabase-schema.sql` dans l'éditeur SQL (crée les tables + l'isolation **Row Level Security** par organisation).
3. Renseignez l'URL et la clé publique (`anon key`) dans **Paramètres → Synchronisation cloud**.
4. Utilisez **Exporter payload sync** pour préparer l'import initial des données locales.
