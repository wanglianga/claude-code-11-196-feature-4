import { createRoot } from 'react-dom/client';
import App from './App';
import './style.css';

// 不启用 StrictMode：计量埋点需要与真实用户操作一一对应，避免开发态双调用污染计数
createRoot(document.getElementById('root')!).render(<App />);
