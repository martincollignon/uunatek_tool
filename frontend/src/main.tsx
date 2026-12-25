import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App';
import './styles/globals.css';
import { useThemeStore } from './stores/themeStore';

// Initialize theme before rendering (idempotent; cleans up previous listener on HMR)
const cleanupTheme = useThemeStore.getState().initTheme();
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    cleanupTheme();
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </React.StrictMode>
);
