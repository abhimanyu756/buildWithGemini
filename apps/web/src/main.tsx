import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, NavLink, Route, Routes } from 'react-router-dom';
import { DocViewerProvider } from './components/DocViewer';
import ControlRoom from './pages/ControlRoom';
import Knowledge from './pages/Knowledge';
import Logs from './pages/Logs';
import Review from './pages/Review';
import Technician from './pages/Technician';
import Tickets from './pages/Tickets';
import './styles.css';

function App() {
  return (
    <BrowserRouter>
      <DocViewerProvider>
      <nav className="topnav">
        <span className="brand">ShopFloor <b>Saathi</b></span>
        <NavLink to="/" end>Technician</NavLink>
        <NavLink to="/control-room">Control room</NavLink>
        <NavLink to="/tickets">Tickets</NavLink>
        <NavLink to="/knowledge">Knowledge</NavLink>
        <NavLink to="/logs">Logs</NavLink>
        <NavLink to="/review">Review</NavLink>
      </nav>
      <Routes>
        <Route path="/" element={<Technician />} />
        <Route path="/control-room" element={<ControlRoom />} />
        <Route path="/tickets" element={<Tickets />} />
        <Route path="/knowledge" element={<Knowledge />} />
        <Route path="/logs" element={<Logs />} />
        <Route path="/review" element={<Review />} />
      </Routes>
      </DocViewerProvider>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
