# MessagerPrive

Messagerie privée et sécurisée (type WhatsApp / Signal / Telegram) construite avec :

- **Cloudflare Workers** — API et logique serveur serverless
- **Turso (LibSQL)** — base de données distribuée pour les utilisateurs, conversations et messages
- **GitHub** — dépôt source et CI (via le MCP GitHub)

## Structure

```
messager-prive/
├── wrangler.toml          # Configuration Cloudflare Workers
├── schema.sql             # Schéma de la base Turso
├── package.json           # Dépendances et scripts
├── src/
│   └── index.js           # Worker principal (routes API)
└── README.md
```

## Mise en place locale

```bash
# 1. Installer les dépendances
npm install

# 2. Se connecter à Cloudflare
wrangler login

# 3. Créer la base de données D1/Turso
wrangler d1 create messager-prive

# 4. Noter le database_id affiché et l'éditer dans wrangler.toml
#    puis lier la base :
wrangler d1 attach messager-prive messager-prive-db

# 5. Appliquer le schéma
wrangler d1 execute messager-prive --file=./schema.sql

# 6. Lancer en développement
npm run dev

# 7. Déployer sur Cloudflare Workers
npm run deploy
```

## Routes API principales

| Méthode | Route | Description |
|---------|-------|-------------|
| `POST` | `/api/register` | Créer un compte utilisateur |
| `POST` | `/api/login` | Se connecter (retourne un token) |
| `GET` | `/api/conversations` | Lister ses conversations |
| `POST` | `/api/conversations` | Créer une conversation |
| `GET` | `/api/conversations/:id/messages` | Voir les messages d'une conversation |
| `POST` | `/api/conversations/:id/messages` | Envoyer un message |

## Dépôt GitHub

Ce projet est versionné sur GitHub via le MCP : `Stoutchy/messager-prive`. Une copie complète reste conservée localement dans `Documents/MessagerPrive`.

## Licence

Privé — usage personnel.
