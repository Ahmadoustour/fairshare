import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { hydrateVaultAesGcmCache } from './services/storageService';
import './index.css';

async function bootstrap() {
  try {
    await hydrateVaultAesGcmCache();
  } catch {}
  createRoot(document.getElementById('root')!).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
}

void bootstrap();

