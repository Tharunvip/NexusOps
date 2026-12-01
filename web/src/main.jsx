import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  initializeSupabase,
  getSupabase
} from './api.js';
import { App } from './App.jsx';
import '../../css/tokens.css';
import '../../css/reset.css';
import '../../css/global.css';
import '../../css/layout.css';
import '../../css/components.css';
import '../../css/forms.css';
import '../../css/tables.css';
import '../../css/pages.css';
import '../../css/responsive.css';
import './styles.css';

async function start() {
  await initializeSupabase();
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App supabase={getSupabase()} />
    </React.StrictMode>
  );
}

start().catch((error) => {
  createRoot(document.getElementById('root')).render(
    <main className="react-start-error">
      <h1>NexusOps could not start</h1>
      <p role="alert">{error.message}</p>
      <p>Check that Spring Boot is running and Supabase is configured.</p>
    </main>
  );
});
