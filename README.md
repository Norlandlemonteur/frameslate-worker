# FrameSlate Worker

Service Node.js pour la fusion de pistes audio multi-micros.

## Variables d'environnement requises

```
CLOUDFLARE_R2_ENDPOINT=https://<account_id>.r2.cloudflarestorage.com
CLOUDFLARE_R2_ACCESS_KEY_ID=...
CLOUDFLARE_R2_SECRET_ACCESS_KEY=...
CLOUDFLARE_R2_BUCKET=frameslate-audio
INTERNAL_API_KEY=... (même valeur que dans Vercel)
```

## Déploiement Railway

1. Créer un nouveau repo GitHub avec ces fichiers
2. Dans Railway → New Project → Deploy from GitHub
3. Ajouter les variables d'environnement
4. Railway détecte automatiquement le Dockerfile

## Endpoints

- `GET /health` — vérifie que le service tourne
- `POST /merge` — fusionne N pistes audio en multicanal
  - Headers: `x-internal-key: <INTERNAL_API_KEY>`
  - Body: `{ keys: ["r2/key1", "r2/key2"], userId: "uuid" }`
  - Returns: `{ mergedKey, mergedUrl, channels }`
