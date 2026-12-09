import React from 'react';
import ReactDOM from 'react-dom/client';

// 100% locally bundled fonts (authentic Latin Modern Roman + KaTeX math, zero external CDNs)
import '@typopro/web-latin-modern/TypoPRO-LatinModernRoman-Regular.css';
import '@typopro/web-latin-modern/TypoPRO-LatinModernRoman-Italic.css';
import '@typopro/web-latin-modern/TypoPRO-LatinModernRoman-Bold.css';
import '@typopro/web-latin-modern/TypoPRO-LatinModernRoman-BoldItalic.css';
import '@typopro/web-latin-modern/TypoPRO-LatinModernMono-Regular.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';

import 'katex/dist/katex.min.css';

import './styles/tokens.css';
import './styles/preview.css';
import './styles/app.css';

import { App } from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
