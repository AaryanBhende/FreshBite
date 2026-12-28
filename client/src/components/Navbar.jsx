import React, { useContext, useState, useEffect } from "react";
import { NavLink, Link, useLocation } from "react-router-dom";
import { AuthContext } from "../context/AuthContext";
import AuthModal from "../pages/AuthModal";
import { readJsonResponse } from "../utils/readJsonResponse";
import profileIcon from "../assets/icons/profile.svg";

export default function Navbar() {
  const { user, token, logout, handleAuthFailure } = useContext(AuthContext);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [kitchenOrderCount, setKitchenOrderCount] = useState(0);
  const [operatorOrderCount, setOperatorOrderCount] = useState(0);
  const [waiterTableCount, setWaiterTableCount] = useState(0);
  const location = useLocation();
  const isAdmin = user?.role === "admin";
  const isDriver = user?.role === "driver";
  const isKitchen = user?.role === "kitchen";
  const isOperator = user?.role === "operator";
  const isWaiter = user?.role === "waiter";

  const closeMenu = () => setMenuOpen(false);

  // Close drawer on route change
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  // Lock page scroll while drawer is open, close on Esc / when resized to desktop
  useEffect(() => {
    document.body.style.overflow = menuOpen ? "hidden" : "";

    const onKey = (e) => e.key === "Escape" && setMenuOpen(false);
    const onResize = () => window.innerWidth > 768 && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);

    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (user?.role !== "admin" || !token) return;

    fetchUnreadCount();
    const interval = setInterval(fetchUnreadCount, 10000);

    const handleReadStateChange = () => {
      fetchUnreadCount();
    };
    window.addEventListener("adminReadMessagesUpdated", handleReadStateChange);

    return () => {
      clearInterval(interval);
      window.removeEventListener("adminReadMessagesUpdated", handleReadStateChange);
    };
  }, [user, token]);

  useEffect(() => {
    if (!isKitchen || !token) return;
    const loadKitchenCount = async () => {
      try {
        const response = await fetch('/api/kds/orders', { headers: { Authorization: `Bearer ${token}` } });
        if (handleAuthFailure(response)) return;
        if (response.ok) setKitchenOrderCount((await readJsonResponse(response)).orders?.length || 0);
      } catch { /* The dashboard displays its own connection state. */ }
    };
    loadKitchenCount();
    const interval = setInterval(loadKitchenCount, 5000);
    return () => clearInterval(interval);
  }, [handleAuthFailure, isKitchen, token]);

  useEffect(() => {
    if (!isOperator || !token) return;
    const loadOperatorCount = async () => {
      try {
        const [takeoutResponse, deliveryResponse, dineInResponse] = await Promise.all([
          fetch('/api/operator/takeout-orders', { headers: { Authorization: `Bearer ${token}` } }),
          fetch('/api/operator/delivery-orders', { headers: { Authorization: `Bearer ${token}` } }),
          fetch('/api/operator/dine-in-sessions', { headers: { Authorization: `Bearer ${token}` } }),
        ]);
        if (handleAuthFailure(takeoutResponse) || handleAuthFailure(deliveryResponse) || handleAuthFailure(dineInResponse)) return;
        const [takeoutData, deliveryData, dineInData] = await Promise.all([
          readJsonResponse(takeoutResponse),
          readJsonResponse(deliveryResponse),
          readJsonResponse(dineInResponse),
        ]);
        if (takeoutResponse.ok && deliveryResponse.ok && dineInResponse.ok) {
          setOperatorOrderCount(
            (Array.isArray(takeoutData.orders) ? takeoutData.orders.length : 0)
            + (Array.isArray(deliveryData.orders) ? deliveryData.orders.length : 0)
            + (Array.isArray(dineInData.sessions) ? dineInData.sessions.length : 0)
          );
        }
      } catch { /* The dashboard displays its own connection state. */ }
    };
    loadOperatorCount();
    const interval = setInterval(loadOperatorCount, 10000);
    return () => clearInterval(interval);
  }, [handleAuthFailure, isOperator, token]);

  useEffect(() => {
    if (!isWaiter || !token) return;
    const loadWaiterCount = async () => {
      try {
        const response = await fetch('/api/waiter/tables?scope=mine', { headers: { Authorization: `Bearer ${token}` } });
        if (handleAuthFailure(response)) return;
        if (response.ok) {
          const data = await readJsonResponse(response);
          setWaiterTableCount(Array.isArray(data.tables) ? data.tables.length : 0);
        }
      } catch { /* The dashboard displays its own connection state. */ }
    };
    loadWaiterCount();
    const interval = setInterval(loadWaiterCount, 10000);
    return () => clearInterval(interval);
  }, [handleAuthFailure, isWaiter, token]);

  const fetchUnreadCount = async () => {
    try {
      const res = await fetch("/api/contact/mailtrap", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (handleAuthFailure(res)) return;
      if (!res.ok) return;
      const messages = await readJsonResponse(res);

      let readMessageIds = [];
      try {
        const saved = localStorage.getItem("admin_read_msg_ids");
        readMessageIds = saved ? JSON.parse(saved) : [];
      } catch {
        readMessageIds = [];
      }

      const unreadMsgs = messages.filter((m) => !readMessageIds.includes(m.id));
      setUnreadCount(unreadMsgs.length);
    } catch (err) {
      console.error("Failed to fetch unread count in Navbar:", err);
    }
  };

  const brandMark = (
    <>
      <img
        className="navbar-logo"
        src="/assets/images/logo.jpg"
        alt="FreshBite Logo"
        onError={(e) => {
          e.target.onerror = null;
          e.target.src = "https://via.placeholder.com/45x45/2e7d32/ffffff?text=FB";
        }}
      />
      <span>FreshBite Cafe</span>
    </>
  );

  return (
    <React.Fragment>
      <header className={`navbar${isDriver || isKitchen || isOperator || isWaiter ? " navbar-driver" : ""}`}>
        <h2 className="navbar-title">
          {isKitchen ? (
            <span className="navbar-brand">{brandMark}</span>
          ) : (
            <Link to={isAdmin ? "/admin" : isDriver ? "/driver" : isOperator ? "/operator" : isWaiter ? "/waiter" : "/"} className="navbar-brand">
              {brandMark}
            </Link>
          )}
        </h2>

        {/* Hamburger (mobile only) */}
        <button
          type="button"
          className={`navbar-toggle${menuOpen ? " open" : ""}`}
          aria-label={menuOpen ? "Close menu" : "Open menu"}
          aria-expanded={menuOpen}
          aria-controls="main-nav"
          onClick={() => setMenuOpen((o) => !o)}
        >
          <span />
          <span />
          <span />
        </button>

        {/* Dimmed backdrop behind drawer */}
        <div
          className={`navbar-backdrop${menuOpen ? " show" : ""}`}
          onClick={closeMenu}
          aria-hidden="true"
        />

        <nav id="main-nav" className={menuOpen ? "open" : ""}>
          <ul className="navbar-links">
            {isKitchen && <li className="driver-portal-badge">Kitchen · {kitchenOrderCount} active</li>}
            {isOperator && <li className="driver-portal-badge"><NavLink to="/operator" end className={({ isActive }) => isActive ? 'active' : ''}>Operator · {operatorOrderCount} active</NavLink></li>}
            {isOperator && <li><NavLink to="/operator/availability" className={({ isActive }) => isActive ? 'active' : ''}>Availability</NavLink></li>}
            {isOperator && <li><NavLink to="/operator/reservations" className={({ isActive }) => isActive ? 'active' : ''}>Reservation</NavLink></li>}
            {isWaiter && <li className="driver-portal-badge"><NavLink to="/waiter" end className={({ isActive }) => isActive ? 'active' : ''}>Waiter · {waiterTableCount} tables</NavLink></li>}
            {!isAdmin && !isDriver && !isKitchen && !isOperator && !isWaiter && <li>
              <NavLink to="/" data-text="Home" className={({ isActive }) => (isActive ? "active" : "")}>
                Home
              </NavLink>
            </li>}
            {!isAdmin && !isDriver && !isKitchen && !isOperator && !isWaiter && <li>
              <NavLink to="/about" data-text="About" className={({ isActive }) => (isActive ? "active" : "")}>
                About
              </NavLink>
            </li>}
            {!isAdmin && !isDriver && !isKitchen && !isOperator && !isWaiter && <li>
              <NavLink to="/menu" data-text="Menu" className={({ isActive }) => (isActive ? "active" : "")}>
                Menu
              </NavLink>
            </li>}
            {!isAdmin && !isDriver && !isKitchen && !isOperator && !isWaiter && <li>
              <NavLink to="/contact" data-text="Contact" className={({ isActive }) => (isActive ? "active" : "")}>
                Contact
              </NavLink>
            </li>}
            {!isAdmin && !isDriver && !isKitchen && !isOperator && !isWaiter && <li>
              <NavLink to="/reservations" data-text="Reservations" className={({ isActive }) => (isActive ? "active" : "")}>
                Reservations
              </NavLink>
            </li>}

            {isAdmin && <>
              <li><NavLink to="/admin" end className={({ isActive }) => isActive ? "active" : ""}>Dashboard</NavLink></li>
              <li><NavLink to="/admin/operations" className={({ isActive }) => isActive ? "active" : ""}>Operations</NavLink></li>
              <li><NavLink to="/admin/marketing" className={({ isActive }) => isActive ? "active" : ""}>Marketing</NavLink></li>
              <li><NavLink to="/admin/management" className={({ isActive }) => isActive ? "active" : ""}>Management</NavLink></li>
            </>}

            {isDriver && <li className="driver-portal-badge"><NavLink to="/driver" end className={({ isActive }) => isActive ? "active" : ""}>Assigned Deliveries</NavLink></li>}

            <li className={`navbar-auth-item${isAdmin || isDriver || isOperator || isWaiter ? " navbar-admin-auth-item" : ""}`}>
              {user ? (
                <div className="navbar-user-info">
                  {isAdmin || isDriver || isKitchen || isOperator || isWaiter ? (
                    <span className="navbar-username" aria-label={user.name || "Profile"} title={user.name || "Profile"}>
                      <img src={profileIcon} alt="" aria-hidden="true" className="navbar-profile-icon" />
                    </span>
                  ) : (
                    <NavLink to="/profile" className="navbar-username" onClick={closeMenu} aria-label="My Profile" title="My Profile">
                      <img src={profileIcon} alt="" aria-hidden="true" className="navbar-profile-icon" />
                    </NavLink>
                  )}
                  <button
                    className="navbar-logout-btn"
                    onClick={() => {
                      closeMenu();
                      logout();
                    }}
                  >
                    Log Out
                  </button>
                </div>
              ) : (
                <button
                  className="btn-primary navbar-login-btn"
                  onClick={() => {
                    closeMenu();
                    setIsModalOpen(true);
                  }}
                >
                  Log In/Sign Up
                </button>
              )}
            </li>
          </ul>
        </nav>
      </header>


      <AuthModal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} />
    </React.Fragment>
  );
}
