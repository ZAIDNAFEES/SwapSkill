import {StrictMode, useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { doc, getDocFromServer } from 'firebase/firestore';
import { db } from './firebase.ts';
import { AppContextProvider } from './context/AppContext.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';

function BootCommitMarker() {
  useEffect(() => {
    if (typeof window !== 'undefined') {
      (window as any).__SWAPSKILL_BOOTED__ = true;
    }
  }, []);
  return null;
}

async function testConnection() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (error instanceof Error && (error.message.includes('the client is offline') || code === 'unavailable')) {
      console.warn("Firestore connection check deferred (client offline or backend temporarily unavailable).");
    }
  }
}
testConnection();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <AppContextProvider>
        <BootCommitMarker />
        <App />
      </AppContextProvider>
    </ErrorBoundary>
  </StrictMode>,
);

