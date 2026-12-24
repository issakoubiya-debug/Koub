# Audit technique & fonctionnel — AGRI MANAGER (v1.0 → v2.0)

Ce document récapitule l'ensemble des problèmes détectés dans la version 1.0 et les corrections apportées dans la version 2.0.

## 1. Calculs financiers & gestion de stock

| Constat v1.0 | Gravité | Correction v2.0 |
|---|---|---|
| `avgCost()` calculait un coût moyen global sur **tous** les achats, y compris futurs : un nouvel achat modifiait rétroactivement la marge des ventes passées. | Critique | Moteur **CMP chronologique mobile** (`computeLedger()`) trié par date : chaque vente valorise son coût au CMP existant à la date de la transaction. |
| Libellé trompeur sur le résultat (`Ventes - coût - frais`) alors que les frais d'achat étaient déjà inclus dans le CMP. | Moyenne | Distinction claire : **Marge brute** (`CA - COGS CMP`) et **Résultat net** (`Marge brute - Charges générales`), avec un module dédié **Dépenses**. |
| Erreurs d'arrondi virgule flottante (`10.1 + 0.2 - 10.3 = -1.77e-15`) pouvant provoquer un faux refus de vente ou `-0 kg`. | Moyenne | Tolérance `EPS = 1e-6` et utilitaire `cleanZero()` sur tous les contrôles de stock et de solde. |
| Utilisation de `toISOString().slice(0, 7)` (UTC) dans `today()` et le graphique 6 mois, décalant les mois selon le fuseau horaire. | Moyenne | Fonctions `localDate()` et `localMonth()` strictement en heure locale. |

## 2. Sécurité & robustesse

| Constat v1.0 | Gravité | Correction v2.0 |
|---|---|---|
| `onclick="invoice('${x.id}')"` exposait une faille XSS potentielle en cas de sauvegarde JSON malveillante. | Élevée | Zéro gestionnaire inline : délégation d'événements via `data-action` / `data-id` et échappement HTML systématique (`escapeHtml()`). |
| `<title>Facture ${x.id}</title>` injecté sans échappement dans `window.open()`. | Moyenne | Suppression totale de `window.open()` au profit d'une modale d'aperçu interne sécurisée. |
| Export CSV exposé à l'injection de formules Excel (`=`, `+`, `-`, `@`). | Moyenne | Protection `csvCell()` préfixant les valeurs dangereuses par `'`. |
| Fuite mémoire dans `exportCSV()` (`URL.revokeObjectURL` absent). | Faible | Nettoyage systématique via `downloadBlob()`. |
| Restauration JSON ne vérifiant pas les types (`Array.isArray`, nombres positifs, champs manquants) ni la réinitialisation de `<input type="file">`. | Moyenne | Validateur/normalisateur complet `normalizeDB()` avec migration transparente **v1 → v2**. |
| En-têtes HTTP de sécurité absents pour le déploiement. | Moyenne | Ajout de `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` et `Permissions-Policy` dans `vercel.json` et `netlify.toml`. |

## 3. Ergonomie, Mobile & PWA

| Constat v1.0 | Gravité | Correction v2.0 |
|---|---|---|
| `manifest.json` avait `"icons": []` — installation Android PWA incomplète. | Élevée | Vraies icônes PNG `192×192`, `512×512`, `maskable 512×512`, `apple-touch-icon 180×180`, `favicon 32×32` et raccourcis Android. |
| `sw.js` ne mettait pas en cache les icônes, pas de `skipWaiting()`, pas de stratégie HTML adaptée aux mises à jour. | Élevée | Service Worker v2 (`network-first` HTML, `stale-while-revalidate` assets, cache complet, exclusion requêtes externes). |
| Barre inférieure mobile à 8 onglets compressés sur ~43px de large. | Élevée | Navigation mobile à **5 onglets clairs** + modale **« Plus »** pour les rubriques secondaires. |
| Graphique des 6 derniers mois sans étiquettes de mois visibles. | Moyenne | Grille alignée avec noms de mois courts et infobulles détaillées achats/ventes. |
| `window.open()` bloqué par les popups mobiles et impression `@media print` imprimant toute la liste des factures. | Élevée | Modale d'aperçu facture intégrée + conteneur `#print-root` dédié n'imprimant **que** la facture active au format A4 blanc. |
| Utilisation de `alert()` / `confirm()` natifs bloquants. | Faible | Notifications toast non bloquantes et modale de confirmation intégrée. |
| Absence d'états `:focus-visible`, `Escape` et attributs ARIA sur les modales. | Moyenne | Attributs `role="dialog"`, `aria-modal`, fermeture par `Escape`, contours focus visibles et thème clair/sombre. |

## 4. Nouvelles fonctionnalités v2.0

- **Produits & unités personnalisés** : ajout/modification/suppression (`kg`, `tonne`, `sac 50kg`, `sac 100kg`, `L`, `unité`) et seuils d'alerte stock bas.
- **Édition & suppression sécurisée** des achats, ventes, dépenses et contacts (blocage si la suppression rendrait un stock négatif).
- **Paiements partiels & suivi complet des créances/dettes** : historique des versements (Espèces, TMoney/Mixx, Flooz, Virement, Chèque) sur ventes ET achats.
- **Module Dépenses / Charges générales** intégré au calcul du résultat net.
- **Autocomplétion Contacts** dans les formulaires d'achats/ventes + solde créance/dette + liens directs Téléphone/WhatsApp.
- **Facture PDF enrichie** (cachet PAYÉE / PARTIELLE / IMPAYÉE, NIF/RCCM, devise, historique versements, partage WhatsApp).
- **Rapports filtrables par période** + performance par produit + double export CSV (Journal & Stocks).
- **Opérateurs locaux & verrouillage PIN** + préparation **Cloud / Supabase** (`supabase-schema.sql` avec isolation RLS multi-organisation).
