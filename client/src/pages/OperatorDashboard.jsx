import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';
import '../assets/style/operator.css';

const PAYMENT_CHANNELS = ['cash', 'card', 'digital'];
const OPERATOR_TABS = [
  { id: 'dine-in', label: 'Dine-In' },
  { id: 'takeout', label: 'Takeout' },
  { id: 'delivery', label: 'Delivery' },
];

const formatDate = (value) => {
  if (!value) return 'Not set';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not set' : date.toLocaleString();
};

const statusLabel = (status) => ({
  pending: 'Pending',
  preparing: 'Preparing',
  ready: 'Ready',
}[status] || 'Pending');

const downloadText = (filename, content) => {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const formatKot = (kot) => [
  'FRESHBITE - KITCHEN ORDER TICKET',
  `Order: ${kot.order_id}`,
  `Sequence: ${kot.sequence || '-'}`,
  `Placed: ${formatDate(kot.created_at)}`,
  `Generated: ${formatDate(kot.generated_at)}`,
  kot.address ? `Address: ${kot.address}` : '',
  '',
  ...kot.items.flatMap((item) => [
    `${item.quantity} x ${item.title}`,
    item.notes ? `  Note: ${item.notes}` : '',
  ]),
  '',
  'END OF KOT',
].join('\n');

const formatBill = (bill) => [
  'FRESHBITE - FINAL BILL',
  `Order: ${bill.order_id}`,
  `Sequence: ${bill.sequence || '-'}`,
  `Placed: ${formatDate(bill.created_at)}`,
  `Generated: ${formatDate(bill.generated_at)}`,
  '',
  ...bill.items.map((item) =>
    `${item.quantity} x ${item.title} @ ₹${Number(item.price).toFixed(2)} = ₹${Number(item.line_total).toFixed(2)}`
  ),
  '',
  `Subtotal: ₹${Number(bill.subtotal).toFixed(2)}`,
  `Discount: ₹${Number(bill.discount_amount).toFixed(2)}`,
  bill.delivery_fee != null ? `Delivery fee: ₹${Number(bill.delivery_fee).toFixed(2)}` : '',
  bill.tip_amount != null ? `Tip: ₹${Number(bill.tip_amount).toFixed(2)}` : '',
  `Fees: ₹${Number(bill.fees).toFixed(2)}`,
  `TOTAL: ₹${Number(bill.total).toFixed(2)}`,
  `Payment method: ${bill.payment_method || 'Not set'}`,
  `Payment status: ${bill.payment_status || 'pending'}`,
  `Payment channel: ${bill.payment_channel || 'Not set'}`,
  '',
  'THANK YOU',
].join('\n');

export default function OperatorDashboard() {
  const { token, user, handleAuthFailure } = useContext(AuthContext);
  const [activeTab, setActiveTab] = useState('takeout');
  const [orders, setOrders] = useState([]);
  const [deliveryOrders, setDeliveryOrders] = useState([]);
  const [dineInSessions, setDineInSessions] = useState([]);
  const [cleaningTables, setCleaningTables] = useState([]);
  const [tabLoading, setTabLoading] = useState({ 'dine-in': true, takeout: true, delivery: true });
  const [tabErrors, setTabErrors] = useState({ 'dine-in': '', takeout: '', delivery: '' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyOrderId, setBusyOrderId] = useState('');
  const [paymentChannels, setPaymentChannels] = useState({});
  const [paymentConfirmed, setPaymentConfirmed] = useState({});
  const [sessionChannels, setSessionChannels] = useState({});
  const [sessionConfirmed, setSessionConfirmed] = useState({});

  const loadOrders = useCallback(async (targetTab = activeTab) => {
    try {
      if (targetTab === 'takeout') {
        const response = await fetch('/api/operator/takeout-orders', { headers: { Authorization: `Bearer ${token}` } });
        if (handleAuthFailure(response)) return;
        const data = await readJsonResponse(response);
        if (!response.ok) throw new Error(data.error || 'Could not load takeout orders.');
        setOrders(Array.isArray(data.orders) ? data.orders : []);
      } else if (targetTab === 'dine-in') {
        const response = await fetch('/api/operator/dine-in-sessions', { headers: { Authorization: `Bearer ${token}` } });
        if (handleAuthFailure(response)) return;
        const data = await readJsonResponse(response);
        if (!response.ok) throw new Error(data.error || 'Could not load dine-in sessions.');
        setDineInSessions(Array.isArray(data.sessions) ? data.sessions : []);
        setCleaningTables(Array.isArray(data.cleaning_tables) ? data.cleaning_tables : []);
      } else if (targetTab === 'delivery') {
        const response = await fetch('/api/operator/delivery-orders', { headers: { Authorization: `Bearer ${token}` } });
        if (handleAuthFailure(response)) return;
        const data = await readJsonResponse(response);
        if (!response.ok) throw new Error(data.error || 'Could not load delivery orders.');
        setDeliveryOrders(Array.isArray(data.orders) ? data.orders : []);
      }
      setTabErrors((prev) => ({ ...prev, [targetTab]: '' }));
      setError('');
    } catch (loadError) {
      const msg = loadError.message || 'Could not load operator orders.';
      setTabErrors((prev) => ({ ...prev, [targetTab]: msg }));
    } finally {
      setTabLoading((prev) => ({ ...prev, [targetTab]: false }));
    }
  }, [activeTab, handleAuthFailure, token]);

  useEffect(() => {
    let active = true;
    const runLoad = () => {
      if (active) loadOrders(activeTab);
    };
    runLoad();
    const interval = setInterval(runLoad, 10000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [activeTab, loadOrders]);

  const loading = tabLoading[activeTab];
  const activeTabError = tabErrors[activeTab];

  const requestOperatorAction = async (orderId, endpoint, body) => {
    setBusyOrderId(orderId);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/operator/orders/${encodeURIComponent(orderId)}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body || {}),
      });
      if (handleAuthFailure(response)) return null;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Operator action failed.');
      return data;
    } catch (actionError) {
      setError(actionError.message || 'Operator action failed.');
      return null;
    } finally {
      setBusyOrderId('');
    }
  };

  const generateKot = async (order) => {
    const data = await requestOperatorAction(order.order_id, '/kot');
    if (!data) return;
    downloadText(`FreshBite-KOT-${order.sequence || order.order_id}.txt`, data.kot?.txt || formatKot(data.kot));
    setNotice(`KOT generated for order ${order.sequence || order.order_id}.`);
    await loadOrders();
  };

  const postOperatorPath = async (busyKey, path, body) => {
    setBusyOrderId(busyKey);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/operator${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body || {}),
      });
      if (handleAuthFailure(response)) return null;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Operator action failed.');
      return data;
    } catch (actionError) {
      setError(actionError.message || 'Operator action failed.');
      return null;
    } finally {
      setBusyOrderId('');
    }
  };

  const markDineInItemDone = async (orderId, itemId) => {
    const data = await postOperatorPath(`item-${itemId}`, `/orders/${encodeURIComponent(orderId)}/items/${encodeURIComponent(itemId)}/done`);
    if (!data) return;
    setNotice(data.all_items_done ? `All items done — order ${orderId} is now Ready.` : 'Item marked ready.');
    await loadOrders();
  };

  const generateSessionBill = async (session) => {
    const data = await postOperatorPath(`session-bill-${session.session_id}`, `/sessions/${encodeURIComponent(session.session_id)}/bill`);
    if (!data) return;
    downloadText(`FreshBite-Session-Bill-T${session.table_number}-${session.session_id}.txt`, data.bill?.txt || '');
    setNotice(`Final bill generated for Table ${session.table_number} (Session #${session.session_id}).`);
    await loadOrders();
  };

  const closeDineInSession = async (session) => {
    const channel = sessionChannels[session.session_id];
    if (!channel || !sessionConfirmed[session.session_id]) {
      setError('Select a payment channel (Cash, Card, or Digital) and confirm payment collection.');
      return;
    }
    const data = await postOperatorPath(`session-close-${session.session_id}`, `/sessions/${encodeURIComponent(session.session_id)}/complete-payment`, {
      payment_channel: channel,
      confirmed: true,
    });
    if (!data) return;
    if (data.receipt?.txt) {
      downloadText(`FreshBite-Receipt-T${session.table_number}-${session.session_id}.txt`, data.receipt.txt);
    }
    setNotice(`Table ${session.table_number} paid & closed. Moved to Cleaning.`);
    await loadOrders();
  };

  const markTableAvailable = async (table) => {
    const data = await postOperatorPath(`table-avail-${table.id}`, `/tables/${encodeURIComponent(table.id)}/mark-available`);
    if (!data) return;
    setNotice(`Table ${table.table_number} is now Available.`);
    await loadOrders();
  };

  const generateBill = async (order) => {
    const data = await requestOperatorAction(order.order_id, '/bill');
    if (!data) return;
    downloadText(`FreshBite-Bill-${order.sequence || order.order_id}.txt`, formatBill(data.bill));
    setNotice(`Final bill generated for order ${order.sequence || order.order_id}.`);
    await loadOrders();
  };

  const closeOrder = async (order) => {
    if (order.order_type === 'Delivery') {
      const channel = order.payment_method === 'online' ? 'online' : 'cash';
      const data = await requestOperatorAction(order.order_id, '/complete-payment', {
        payment_channel: channel,
        confirmed: true,
      });
      if (!data) return;
      setNotice(`Delivery ${order.sequence || order.order_id} is Paid & Completed.`);
      await loadOrders();
      return;
    }
    const onlinePayment = order.payment_method === 'online';
    const alreadyPaidOnline = onlinePayment && order.payment_status === 'paid';
    const channel = onlinePayment ? 'online' : paymentChannels[order.order_id];
    if (!channel || (!alreadyPaidOnline && !paymentConfirmed[order.order_id])) {
      setError('Select a payment channel and confirm payment collection.');
      return;
    }
    const data = await requestOperatorAction(order.order_id, '/complete-payment', {
      payment_channel: channel,
      confirmed: true,
    });
    if (!data) return;
    setNotice(`Order ${order.sequence || order.order_id} is Paid & Completed.`);
    await loadOrders();
  };

  const markDeliveryReady = async (order) => {
    const data = await requestOperatorAction(order.order_id, '/ready');
    if (!data) return;
    setNotice(`Delivery ${order.sequence || order.order_id} is ready.`);
    await loadOrders();
  };

  const confirmPickup = async (order) => {
    const data = await requestOperatorAction(order.order_id, '/pickup');
    if (!data) return;
    setNotice(`Delivery ${order.sequence || order.order_id} is out for delivery.`);
    await loadOrders();
  };
  
  const activeCount = useMemo(
    () => orders.length + deliveryOrders.length + dineInSessions.length,
    [deliveryOrders, dineInSessions, orders]
  );

  return (
    <main className="operator-page">
      <header className="operator-heading">
        <div>
          <p>FreshBite Operations Console</p>
          <h1>Welcome, {user?.name || 'Operator'}</h1>
          <span>Manage Dine-in sessions, Takeout, and Delivery KOTs, readiness, bills, and payments.</span>
        </div>
        <strong>{activeCount} active {activeCount === 1 ? 'order / session' : 'orders / sessions'}</strong>
      </header>

      {error && <p className="operator-error" role="alert">{error}</p>}
      {activeTabError && activeTabError !== error && <p className="operator-error" role="alert">{activeTabError}</p>}
      {notice && <p className="operator-notice" role="status">{notice}</p>}

      <div className="operator-tabs" role="tablist" aria-label="Order type views">
        {OPERATOR_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`operator-tab${activeTab === tab.id ? ' active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'takeout' && (loading ? (
        <p className="operator-empty">Loading takeout orders…</p>
      ) : orders.length === 0 ? (
        <p className="operator-empty">No active takeout orders.</p>
      ) : (
        <section className="operator-order-list" aria-label="Active takeout orders">
          {orders.map((order) => {
            const onlinePayment = order.payment_method === 'online';
            const alreadyPaidOnline = onlinePayment && order.payment_status === 'paid';
            const availableChannels = onlinePayment ? ['online'] : PAYMENT_CHANNELS;
            const canClose = order.bill_generated && (alreadyPaidOnline || paymentChannels[order.order_id]);
            return (
              <article className="operator-order-card" key={order.order_id}>
                <header>
                  <div>
                    <span>Takeout #{order.sequence || order.order_id}</span>
                    <h2>{formatDate(order.created_at)}</h2>
                  </div>
                  <strong>₹{Number(order.total).toFixed(2)}</strong>
                </header>

                <div className="operator-state-grid">
                  <p><span>Kitchen</span><strong>{statusLabel(order.kitchen_status)}</strong></p>
                  <p><span>KOT</span><strong>{order.kot_generated ? 'Generated' : 'Not generated'}</strong></p>
                  <p><span>Payment</span><strong>{order.payment_status === 'paid' ? 'Paid' : 'Pending'}</strong></p>
                  <p><span>Bill</span><strong>{order.bill_generated ? 'Generated' : 'Not generated'}</strong></p>
                </div>

                <p className="operator-attribution">
                  <span>
                    <strong>Taken by:</strong> {order.taken_by_name || 'Customer / Legacy'}
                    {order.taken_by_role && order.taken_by_role !== 'waiter' ? ` (${order.taken_by_role})` : ''}
                  </span>
                  {order.is_on_behalf && (
                    <span className="operator-on-behalf-badge">
                      On behalf of {order.table_owner_waiter_name || 'another waiter'}
                    </span>
                  )}
                </p>

                <div className="operator-payment-note">
                  <strong>{onlinePayment ? 'Pay Online selected' : 'Cash on Delivery selected'}</strong>
                  <span>
                    {alreadyPaidOnline
                      ? `Online payment is already paid${order.payment_channel ? ` via ${order.payment_channel}` : ''}.`
                      : 'Confirm payment collection before closing this order.'}
                  </span>
                </div>

                <ul className="operator-item-list">
                  {order.items.map((item) => (
                    <li key={item.id}>
                      <div><strong>{item.quantity}× {item.title}</strong>{item.notes && <span>Note: {item.notes}</span>}</div>
                      <strong>₹{Number(item.line_total).toFixed(2)}</strong>
                    </li>
                  ))}
                </ul>

                <div className="operator-actions">
                  <button type="button" onClick={() => generateKot(order)} disabled={busyOrderId === order.order_id}>
                    {order.kot_generated ? 'Download KOT' : 'Generate KOT'}
                  </button>
                  <button type="button" title={!order.kot_generated ? 'Generate KOT first' : undefined} onClick={() => generateBill(order)} disabled={!order.kot_generated || busyOrderId === order.order_id}>
                    Generate Final Bill
                  </button>
                </div>
                {!order.kot_generated && <small className="operator-action-hint">Generate KOT before generating the final bill.</small>}

                {!alreadyPaidOnline && (
                  <div className="operator-payment-closure">
                    <label>
                      Collection channel
                      <select
                        value={paymentChannels[order.order_id] || ''}
                        onChange={(event) => setPaymentChannels((current) => ({
                          ...current,
                          [order.order_id]: event.target.value,
                        }))}
                      >
                        <option value="">Select channel</option>
                        {availableChannels.map((channel) => (
                          <option key={channel} value={channel}>{channel[0].toUpperCase() + channel.slice(1)}</option>
                        ))}
                      </select>
                    </label>
                    <label className="operator-confirm-check">
                      <input
                        type="checkbox"
                        checked={Boolean(paymentConfirmed[order.order_id])}
                        onChange={(event) => setPaymentConfirmed((current) => ({
                          ...current,
                          [order.order_id]: event.target.checked,
                        }))}
                      />
                      Payment has been collected
                    </label>
                  </div>
                )}

                <button
                  type="button"
                  className="operator-close-button"
                  disabled={!canClose || busyOrderId === order.order_id}
                  onClick={() => closeOrder(order)}
                >
                  Process Payment & Close Order
                </button>
              </article>
            );
          })}
        </section>
      ))}
      {activeTab === 'dine-in' && (loading ? (
        <p className="operator-empty">Loading dine-in sessions…</p>
      ) : (
        <section className="operator-order-list" aria-label="Active dine-in sessions">
          <h2 className="operator-section-title">Active Dine-In Sessions</h2>
          {dineInSessions.length === 0 ? (
            <p className="operator-empty">No active dine-in sessions.</p>
          ) : (
            dineInSessions.map((session) => {
              const waiterNames = [...new Set((session.orders || []).map((o) => o.placed_by_waiter_name).filter(Boolean))];
              const billGenerated = (session.orders || []).some((o) => o.bill_generated);
              const canCloseSession = Boolean(sessionChannels[session.session_id] && sessionConfirmed[session.session_id]);
              return (
                <article className="operator-order-card" key={session.session_id}>
                  <header>
                    <div>
                      <span>
                        {session.table_zone === 'Bar' ? 'Bar' : 'Table'} {session.table_number} · {session.table_zone}
                        {session.billing && <span className="operator-bill-badge">Bill Requested</span>}
                      </span>
                      <h2>Session #{session.session_id} · {session.round_count} {session.round_count === 1 ? 'round' : 'rounds'}</h2>
                    </div>
                    <strong>₹{Number(session.total).toFixed(2)}</strong>
                  </header>

                  <div className="operator-state-grid">
                    <p><span>Table Status</span><strong>{session.table_service_status}</strong></p>
                    <p><span>Primary Waiter</span><strong>{session.assigned_waiter_name || 'Unassigned'}</strong></p>
                    <p><span>Round Waiters</span><strong>{waiterNames.length ? waiterNames.join(', ') : 'Customer / Guest'}</strong></p>
                    <p><span>Opened</span><strong>{formatDate(session.opened_at)}</strong></p>
                  </div>

                  {(session.orders || []).map((order, roundIdx) => (
                    <div className="operator-round-block" key={order.order_id}>
                      <div className="operator-round-head">
                        <div>
                          <strong>Round {roundIdx + 1} · {order.order_id}</strong>
                          <div>Taken by: {order.taken_by_name || order.placed_by_waiter_name || 'Customer / Guest'} · {formatDate(order.created_at)} · Kitchen: <strong>{statusLabel(order.kitchen_status)}</strong></div>
                        </div>
                        <button
                          type="button"
                          className="operator-mini-btn"
                          disabled={busyOrderId === order.order_id}
                          onClick={() => generateKot(order)}
                        >
                          {order.kot_generated ? 'Download KOT' : 'Generate KOT'}
                        </button>
                      </div>

                      <ul className="operator-item-list">
                        {(order.items || []).map((item) => {
                          const canMarkDone = ['pending', 'sent_to_kitchen', 'preparing'].includes(item.item_status);
                          return (
                            <li key={item.id}>
                              <div>
                                <strong>{item.quantity}× {item.title}</strong>
                                {item.notes && <span>Note: {item.notes}</span>}
                                <span>Status: {item.item_status}</span>
                              </div>
                              <div className="operator-item-actions">
                                <strong>₹{Number(item.line_total).toFixed(2)}</strong>
                                {canMarkDone && (
                                  <>
                                  <button
                                    type="button"
                                    className="operator-mini-btn"
                                    title={!order.kot_generated ? 'Generate KOT first' : undefined}
                                    disabled={!order.kot_generated || busyOrderId === `item-${item.id}`}
                                    onClick={() => markDineInItemDone(order.order_id, item.id)}
                                  >
                                    Mark Done
                                  </button>
                                  {!order.kot_generated && <small className="operator-action-hint">Generate KOT first</small>}
                                  </>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}

                  <div className="operator-actions operator-actions--spaced">
                    <button
                      type="button"
                      title={!session.billing || !session.bill_requested_at ? 'Waiting for waiter bill request' : undefined}
                      disabled={!session.billing || !session.bill_requested_at || busyOrderId === `session-bill-${session.session_id}`}
                      onClick={() => generateSessionBill(session)}
                    >
                      {billGenerated ? 'Download Final Bill' : 'Generate Final Bill'}
                    </button>
                  </div>
                  {(!session.billing || !session.bill_requested_at) && <small className="operator-action-hint">Waiting for waiter bill request.</small>}

                  <div className="operator-payment-closure">
                    <label>
                      Collection channel
                      <select
                        value={sessionChannels[session.session_id] || ''}
                        onChange={(event) => setSessionChannels((current) => ({
                          ...current,
                          [session.session_id]: event.target.value,
                        }))}
                      >
                        <option value="">Select channel</option>
                        {PAYMENT_CHANNELS.map((channel) => (
                          <option key={channel} value={channel}>{channel[0].toUpperCase() + channel.slice(1)}</option>
                        ))}
                      </select>
                    </label>
                    <label className="operator-confirm-check">
                      <input
                        type="checkbox"
                        checked={Boolean(sessionConfirmed[session.session_id])}
                        onChange={(event) => setSessionConfirmed((current) => ({
                          ...current,
                          [session.session_id]: event.target.checked,
                        }))}
                      />
                      Payment has been collected
                    </label>
                  </div>

                  <button
                    type="button"
                    className="operator-close-button"
                    disabled={!session.billing || !session.bill_requested_at || !canCloseSession || busyOrderId === `session-close-${session.session_id}`}
                    onClick={() => closeDineInSession(session)}
                  >
                    Process Payment & Close Table Order
                  </button>
                </article>
              );
            })
          )}
        </section>
      ))}

      {activeTab === 'dine-in' && !loading && cleaningTables.length > 0 && (
        <section className="operator-order-list" aria-label="Tables awaiting cleaning reset">
          <h2 className="operator-section-title">Tables in Cleaning</h2>
          <div className="operator-cleaning-grid">
            {cleaningTables.map((table) => (
              <div className="operator-cleaning-card" key={table.id}>
                <div>
                  <strong>{table.zone === 'Bar' ? 'Bar' : 'Table'} {table.table_number}</strong>
                  <div className="operator-cleaning-meta">{table.zone} · Cleaning</div>
                </div>
                <button
                  type="button"
                  className="operator-mini-btn"
                  disabled={busyOrderId === `table-avail-${table.id}`}
                  onClick={() => markTableAvailable(table)}
                >
                  Mark Table Available
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {activeTab === 'delivery' && (loading ? (
        <p className="operator-empty">Loading delivery orders…</p>
      ) : deliveryOrders.length === 0 ? (
        <p className="operator-empty">No active delivery orders.</p>
      ) : (
        <section className="operator-order-list operator-delivery-list" aria-label="Active delivery orders">
          <h2 className="operator-section-title">Active Delivery Orders</h2>
          {deliveryOrders.map((order) => {
            const isCod = order.payment_method === 'cod';
            const isDelivered = order.delivery_status === 'delivered';
            const canCloseCod = isCod && isDelivered && order.payment_status !== 'paid';
            const canCloseOnline = !isCod && isDelivered && order.payment_status === 'paid';
            const payable = isCod
              ? (order.cod_collected_amount ?? order.total)
              : order.total;
            return (
              <article className="operator-order-card" key={order.order_id}>
                <header>
                  <div>
                    <span>Delivery #{order.sequence || order.order_id}</span>
                    <h2>{formatDate(order.created_at)}</h2>
                  </div>
                  <strong>₹{Number(order.total).toFixed(2)}</strong>
                </header>

                <div className="operator-state-grid">
                  <p><span>Kitchen</span><strong>{statusLabel(order.kitchen_status)}</strong></p>
                  <p><span>KOT</span><strong>{order.kot_generated ? 'Generated' : 'Not generated'}</strong></p>
                  <p><span>Pickup</span><strong>{order.pickup_status === 'picked_up' ? 'Confirmed' : order.pickup_status || 'Pending'}</strong></p>
                  <p><span>Payment</span><strong>{order.payment_status === 'paid' ? 'Paid' : 'Pending'}</strong></p>
                </div>

                <div className="operator-payment-note">
                  <strong>{isCod ? 'Cash on Delivery' : 'Pay Online'}</strong>
                  <span>
                    {isCod
                      ? `COD amount: ₹${Number(payable).toFixed(2)}${isDelivered ? ' · OTP delivery confirmed' : ' · Pay after OTP delivery confirmation'}`
                      : `Online payment ${order.payment_status === 'paid' ? 'paid' : 'pending'} · closes automatically after OTP confirmation`}
                  </span>
                </div>
                <p className="operator-delivery-meta">
                  <strong>Customer:</strong> {order.customer_name || 'Guest'}{order.customer_email ? ` · ${order.customer_email}` : ''}
                  <br /><strong>Address:</strong> {order.address || 'Not set'}
                  <br /><strong>Driver:</strong> {order.driver_name || 'Not assigned'}
                </p>

                <p className="operator-attribution">
                  <span>
                    <strong>Taken by:</strong> {order.taken_by_name || 'Customer / Legacy'}
                    {order.taken_by_role && order.taken_by_role !== 'waiter' ? ` (${order.taken_by_role})` : ''}
                  </span>
                  {order.is_on_behalf && (
                    <span className="operator-on-behalf-badge">
                      On behalf of {order.table_owner_waiter_name || 'another waiter'}
                    </span>
                  )}
                </p>

                <ul className="operator-item-list">
                  {(order.items || []).map((item) => (
                    <li key={item.id}>
                      <div><strong>{item.quantity}× {item.title}</strong>{item.notes && <span>Note: {item.notes}</span>}</div>
                      <strong>₹{Number(item.line_total).toFixed(2)}</strong>
                    </li>
                  ))}
                </ul>

                <div className="operator-actions">
                  <button type="button" onClick={() => generateKot(order)} disabled={busyOrderId === order.order_id}>
                    {order.kot_generated ? 'Download KOT' : 'Generate KOT'}
                  </button>
                  <button type="button" onClick={() => markDeliveryReady(order)} disabled={!order.kot_generated || order.kitchen_status === 'ready' || busyOrderId === order.order_id}>
                    Mark as Ready
                  </button>
                  <button type="button" onClick={() => generateBill(order)} disabled={!order.kot_generated || busyOrderId === order.order_id}>
                    Generate Final Bill
                  </button>
                  <button type="button" onClick={() => confirmPickup(order)} disabled={order.pickup_status === 'picked_up' || order.kitchen_status !== 'ready' || busyOrderId === order.order_id}>
                    Confirm Pickup
                  </button>
                </div>

                {(canCloseCod || canCloseOnline) && (
                  <button
                    type="button"
                    className="operator-close-button"
                    disabled={busyOrderId === order.order_id}
                    onClick={() => closeOrder(order)}
                  >
                    {canCloseCod ? `Process Cash Payment & Close Order · ₹${Number(payable).toFixed(2)}` : 'Close Online-Paid Order'}
                  </button>
                )}
              </article>
            );
          })}
        </section>
      ))}
    </main>
  );
}
