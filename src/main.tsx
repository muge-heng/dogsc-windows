import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { AreaPickerApp } from './components/AreaPickerApp';
import { FloatingRecorderApp } from './components/FloatingRecorderApp';
import { MemoWindowApp } from './components/MemoWindowApp';
import './styles/tokens.css';
import './styles/editor.css';

const windowMode = new URLSearchParams(window.location.search).get('window');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {windowMode === 'recorder' ? (
      <FloatingRecorderApp />
    ) : windowMode === 'area-picker' ? (
      <AreaPickerApp />
    ) : windowMode === 'memo' ? (
      <MemoWindowApp />
    ) : (
      <App />
    )}
  </React.StrictMode>
);
