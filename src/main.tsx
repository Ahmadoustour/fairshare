import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { hydrateVaultAesGcmCache } from './services/storageService';
import './index.css';

const VAULT_BOOT_TIMEOUT_MS = 2500;

async function bootstrap() {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      hydrateVaultAesGcmCache(),
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(resolve, VAULT_BOOT_TIMEOUT_MS);
      }),
    ]);
  } catch {} finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
  createRoot(document.getElementById('root')!).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
}

void bootstrap();

