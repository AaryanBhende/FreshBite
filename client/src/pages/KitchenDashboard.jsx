import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';
import '../assets/style/kitchen.css';

const elapsed = (createdAt, now) => Math.max(0, Math.floor((now - new Date(createdAt).getTime()) / 1000));
const formatClock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

const orderTypeLabel = (type) => {
  const key = String(type || '').toLowerCase().replace(/[-_\s]/g, '');
  if (key === 'dinein') return 'Dine-In';
  if (key === 'takeout') return 'Takeout';
  if (key === 'delivery') return 'Delivery';
  return type || 'Order';
};

const ticketAge = (seconds, status) => {
  if (seconds >= 1200) return 'late';
  if (seconds >= 600 || String(status || '').toLowerCase() === 'preparing') return 'warning';
  return 'fresh';
};

export default function KitchenDashboard() {
  const { token, user, handleAuthFailure } = useContext(AuthContext);
  const [orders, setOrders] = useState([]);
  const [now, setNow] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const knownOrders = useRef(new Set());
  const audioContext = useRef(null);

  const headers = { Authorization: `Bearer ${token}` };
  const refresh = useCallback(async () => {
    try {
      const orderRes = await fetch('/api/kds/orders', { headers });
      if (handleAuthFailure(orderRes)) return;
      const orderData = await readJsonResponse(orderRes);
      if (!orderRes.ok) throw new Error(orderData.error || 'Could not load kitchen orders.');
      const nextOrders = orderData.orders || [];
      const fresh = nextOrders.filter(order => !knownOrders.current.has(order.order_id));
      if (knownOrders.current.size && fresh.length) {
        try {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          audioContext.current ||= new AudioCtx();
          const ctx = audioContext.current;
          const oscillator = ctx.createOscillator();
          const gain = ctx.createGain();
          oscillator.connect(gain); gain.connect(ctx.destination);
          oscillator.frequency.value = 880; gain.gain.value = 0.12;
          oscillator.start(); oscillator.stop(ctx.currentTime + 0.22);
        } catch { /* Audio may be unavailable until the user interacts with the page. */ }
      }
      nextOrders.forEach(order => knownOrders.current.add(order.order_id));
      setOrders(nextOrders);
      setError('');
    } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [handleAuthFailure, token]);

  useEffect(() => {
    if (user?.role !== 'kitchen') { setLoading(false); return undefined; }
    refresh();
    const poll = setInterval(refresh, 5000);
    const ticker = setInterval(() => setNow(Date.now()), 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    return () => {
      clearInterval(poll);
      clearInterval(ticker);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh, user?.role]);

  const averageSeconds = orders.length
    ? Math.round(orders.reduce((sum, order) => sum + elapsed(order.created_at, now), 0) / orders.length)
    : 0;

  return <main className="kds-page">
    <section className="kds-summary" aria-label="Kitchen ticket summary">
      <div className="kds-summary-title">
        <p className="kds-eyebrow">FreshBite Kitchen</p>
        <strong>Kitchen Display</strong>
      </div>
      <div className="kds-summary-metrics">
        <span className="kds-live"><i /> Live</span>
        <span className="kds-metric"><b>{orders.length}</b> active tickets</span>
        <span className="kds-metric"><b>{formatClock(averageSeconds)}</b> avg time</span>
      </div>
    </section>

    {error && <p className="kds-error" role="alert">{error}</p>}

    {loading ? (
      <div className="kds-empty">Loading tickets…</div>
    ) : orders.length ? (
      <section className="kds-wall" aria-label="Active kitchen tickets">
        {orders.map(order => {
          const seconds = elapsed(order.created_at, now);
          const age = ticketAge(seconds, order.kitchen_status);
          return <article className={`kds-ticket ${age}`} key={order.order_id}>
            <header className="kds-ticket-header">
              <div className="kds-ticket-id">
                <span className="kds-type">{orderTypeLabel(order.order_type)}</span>
                <strong>{order.table_number ? `Table ${order.table_number}` : `#${order.order_id.slice(-6)}`}</strong>
                <span className="kds-ticket-sub">{order.table_number ? (order.table_zone || 'Dine-In') : (order.customer_name || 'Guest')}</span>
              </div>
              <span className="kds-ticket-timer">{formatClock(seconds)}</span>
            </header>
            <ul className="kds-ticket-items">
              {order.items.map(item => (
                <li className="kds-ticket-item" key={item.id}>
                  <span><b>{item.quantity}×</b> {item.title}</span>
                  {item.notes && <p className="kds-ticket-note">{item.notes}</p>}
                </li>
              ))}
            </ul>
          </article>;
        })}
      </section>
    ) : (
      <div className="kds-empty">All caught up — no active tickets</div>
    )}
  </main>;
}
