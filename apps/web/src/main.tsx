import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, NavLink, Route, Routes } from 'react-router-dom';
import ControlRoom from './pages/ControlRoom';
import Review from './pages/Review';
import Technician from './pages/Technician';
import './styles.css';

function App() {
  return (
    <BrowserRouter>
      <nav className="topnav">
        <span className="brand">ShopFloor <b>Saathi</b></span>
        <NavLink to="/" end>Technician</NavLink>
        <NavLink to="/control-room">Control room</NavLink>
        <NavLink to="/review">Review</NavLink>
      </nav>
      <Routes>
        <Route path="/" element={<Technician />} />
        <Route path="/control-room" element={<ControlRoom />} />
        <Route path="/review" element={<Review />} />
      </Routes>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
