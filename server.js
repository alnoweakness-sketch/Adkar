import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const publicDir = path.join(__dirname, 'public');
const indexFile = path.join(__dirname, 'index.html');
const firebaseConfigFile = path.join(__dirname, 'firebase-applet-config.json');

app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/healthz', (_req, res) => {
  res.status(200).json({ status: 'ok', app: 'Adkar Finance' });
});

app.get('/api/runtime-config', (_req, res) => {
  let firebaseConfig = null;
  if (process.env.FIREBASE_API_KEY && process.env.FIREBASE_PROJECT_ID) {
    firebaseConfig = {
      apiKey: process.env.FIREBASE_API_KEY,
      authDomain: process.env.FIREBASE_AUTH_DOMAIN || '',
      projectId: process.env.FIREBASE_PROJECT_ID,
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET || '',
      messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
      appId: process.env.FIREBASE_APP_ID || '',
      firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || '(default)'
    };
  } else if (fs.existsSync(firebaseConfigFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(firebaseConfigFile, 'utf8'));
      if (parsed && parsed.apiKey && parsed.projectId) {
        firebaseConfig = parsed;
      }
    } catch {
      firebaseConfig = null;
    }
  }
  res.status(200).json({
    mode: firebaseConfig ? 'firebase-ready' : 'local',
    firebaseConfig
  });
});

app.use('/public', express.static(publicDir, { dotfiles: 'ignore', index: false }));

app.get('/', (_req, res) => {
  res.sendFile(indexFile);
});

app.get('/{*splat}', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  if (req.path.includes('.')) {
    return res.status(404).send('Not found');
  }
  return res.sendFile(indexFile);
});

app.listen(PORT, HOST, () => {
  console.log(`Adkar Finance server running at http://${HOST}:${PORT}`);
});
