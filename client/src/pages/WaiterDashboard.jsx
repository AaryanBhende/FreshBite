import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';
import { formatShiftDescription } from '../utils/reservationSlots';
import '../assets/style/waiter.css';

const TABLE_STATUS_LABEL = {
  available: 'Available',
  occupied: 'Occupied',
  billing: 'Billing',
  cleaning: 'Cleaning',
};

const ORDER_STATUS_LABEL = {
  placed: 'Placed',
  sent_to_kitchen: 'Sent to Kitchen',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
  completed: 'Completed',
};

const ITEM_STATUS_LABEL = {
  pending: 'Pending',
  sent_to_kitchen: 'Sent to Kitchen',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
  cancelled: 'Cancelled',
};

const formatElapsed = (openedAt, now) => {
  if (!openedAt) return '—';
  const seconds = Math.max(0, Math.floor((now - new Date(openedAt).getTime()) / 1000));
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return `${mins}:${String(secs).padStart(2, '0')}`;
};

const formatTimestamp = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
};

export default function WaiterDashboard() {
  const { token, user, handleAuthFailure } = useContext(AuthContext);
  const [myTables, setMyTables] = useState([]);
  const [otherTables, setOtherTables] = useState([]);
  const [showAllTables, setShowAllTables] = useState(false);
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [tableDetail, setTableDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now());
  const [busyAction, setBusyAction] = useState('');
  const [takeoverNote, setTakeoverNote] = useState('');
  const [takeoverBusy, setTakeoverBusy] = useState(false);
  const [cancelItemId, setCancelItemId] = useState(null);
  const [cancelReason, setCancelReason] = useState('');

  // Order builder state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [menuItems, setMenuItems] = useState([]);
  const [menuCategory, setMenuCategory] = useState('All');
  const [menuSearch, setMenuSearch] = useState('');
  const [draftCart, setDraftCart] = useState({});

  const loadTables = useCallback(async () => {
    try {
      const requests = [
        fetch('/api/waiter/tables?scope=mine', { headers: { Authorization: `Bearer ${token}` } }),
      ];
      if (showAllTables) {
        requests.push(fetch('/api/waiter/tables?scope=other', { headers: { Authorization: `Bearer ${token}` } }));
      }
      const responses = await Promise.all(requests);
      if (responses.some((res) => handleAuthFailure(res))) return;

      const mineData = await readJsonResponse(responses[0]);
      if (!responses[0].ok) throw new Error(mineData.error || 'Could not load assigned tables.');
      setMyTables(Array.isArray(mineData.tables) ? mineData.tables : []);

      if (showAllTables && responses[1]) {
        const allData = await readJsonResponse(responses[1]);
        if (!responses[1].ok) throw new Error(allData.error || 'Could not load other tables.');
        setOtherTables(Array.isArray(allData.tables) ? allData.tables : []);
      }
      setError('');
    } catch (loadErr) {
      setError(loadErr.message || 'Could not load tables.');
    } finally {
      setLoading(false);
    }
  }, [handleAuthFailure, showAllTables, token]);

  const loadTableDetail = useCallback(async (tableId) => {
    if (!tableId) return;
    setDetailLoading(true);
    try {
      const res = await fetch(`/api/waiter/tables/${encodeURIComponent(tableId)}/orders`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) throw new Error(data.error || 'Could not load table orders.');
      setTableDetail(data);
    } catch (detailErr) {
      setError(detailErr.message || 'Could not load table orders.');
    } finally {
      setDetailLoading(false);
    }
  }, [handleAuthFailure, token]);

  const loadMenu = useCallback(async () => {
    try {
      const res = await fetch('/api/menu');
      if (!res.ok) return;
      const data = await readJsonResponse(res);
      if (Array.isArray(data)) setMenuItems(data);
    } catch { /* Menu errors are surfaced on order attempt if needed. */ }
  }, []);

  useEffect(() => {
    loadTables();
    loadMenu();
    const poll = setInterval(loadTables, 3000);
    const ticker = setInterval(() => setNow(Date.now()), 1000);
    const onFocusOrVisible = () => {
      if (document.visibilityState !== 'hidden') loadTables();
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      clearInterval(poll);
      clearInterval(ticker);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [loadMenu, loadTables]);

  useEffect(() => {
    if (!selectedTableId) return undefined;
    loadTableDetail(selectedTableId);
    const pollDetail = setInterval(() => loadTableDetail(selectedTableId), 3000);
    const onFocusDetail = () => {
      if (document.visibilityState !== 'hidden') loadTableDetail(selectedTableId);
    };
    window.addEventListener('focus', onFocusDetail);
    return () => {
      clearInterval(pollDetail);
      window.removeEventListener('focus', onFocusDetail);
    };
  }, [loadTableDetail, selectedTableId]);

  const selectTable = (tableId) => {
    setSelectedTableId(tableId);
    setTableDetail(null);
    setBuilderOpen(false);
    setReviewOpen(false);
    setDraftCart({});
    setNotice('');
    setError('');
    setTakeoverNote('');
  };

  const closeTableModal = useCallback(() => {
    setSelectedTableId(null);
    setTableDetail(null);
    setBuilderOpen(false);
    setReviewOpen(false);
    setDraftCart({});
  }, []);

  useEffect(() => {
    if (!selectedTableId) return undefined;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (event) => {
      if (event.key === 'Escape') closeTableModal();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [closeTableModal, selectedTableId]);

  const markItemServed = async (itemId) => {
    setBusyAction(`serve-${itemId}`);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`/api/waiter/orders/items/${encodeURIComponent(itemId)}/served`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) throw new Error(data.error || 'Could not mark item served.');
      setNotice('Item marked as served.');
      await Promise.all([loadTables(), loadTableDetail(selectedTableId)]);
    } catch (err) {
      setError(err.message || 'Could not mark item served.');
    } finally {
      setBusyAction('');
    }
  };

  const requestBill = async (tableId) => {
    setBusyAction(`bill-${tableId}`);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`/api/waiter/tables/${encodeURIComponent(tableId)}/request-bill`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) throw new Error(data.error || 'Could not request bill.');
      setNotice('Bill requested. The operator can now generate the final bill and close the table.');
      await Promise.all([loadTables(), loadTableDetail(tableId)]);
    } catch (err) {
      setError(err.message || 'Could not request bill.');
    } finally {
      setBusyAction('');
    }
  };

  // Reassign this table to the caller. When there is an active booking we use the reservation-level
  // takeover endpoint (keeps the reservation's waiter in sync); otherwise we use the table-level
  // endpoint so ANY table (available, unassigned, or owned by another waiter) can be claimed.
  const takeoverTable = async (tableId) => {
    const reservationId = tableDetail?.active_session?.reservation_id || null;
    const endpoint = reservationId
      ? `/api/reservations/${encodeURIComponent(reservationId)}/takeover`
      : `/api/waiter/tables/${encodeURIComponent(tableId)}/takeover`;
    setTakeoverBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: takeoverNote.trim() }),
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) throw new Error(data.error || 'Could not take over this table.');
      setNotice(data.message || 'Table taken over. You are now the primary waiter.');
      setTakeoverNote('');
      await Promise.all([loadTables(), loadTableDetail(tableId)]);
    } catch (err) {
      setError(err.message || 'Could not take over this table.');
    } finally {
      setTakeoverBusy(false);
    }
  };

  const untakeoverTable = async (tableId) => {
    setTakeoverBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`/api/waiter/tables/${encodeURIComponent(tableId)}/untakeover`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: takeoverNote.trim() }),
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) {
        const err = new Error(data.error || 'Could not release this table.');
        err.status = res.status;
        throw err;
      }
      setNotice(data.message || 'Temporary takeover ended.');
      setTakeoverNote('');
      await Promise.all([loadTables(), loadTableDetail(tableId)]);
    } catch (err) {
      setError(err.message || 'Could not release this table.');
      if (err.status === 409) await loadTableDetail(tableId);
    } finally {
      setTakeoverBusy(false);
    }
  };

  const cancelItem = async (itemId) => {
    setBusyAction(`cancel-${itemId}`);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`/api/waiter/orders/items/${encodeURIComponent(itemId)}/cancel`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) {
        const err = new Error(data.error || 'Could not cancel this item.');
        err.status = res.status;
        throw err;
      }
      setNotice('Order item cancelled.');
      setCancelItemId(null);
      setCancelReason('');
      await Promise.all([loadTables(), loadTableDetail(selectedTableId)]);
    } catch (err) {
      setError(err.message || 'Could not cancel this item.');
      if (err.status === 409) await loadTableDetail(selectedTableId);
    } finally {
      setBusyAction('');
    }
  };

  const updateDraftQty = (item, delta) => {
    setDraftCart((prev) => {
      const current = prev[item.id] || { item, quantity: 0, notes: '' };
      const nextQty = Math.max(0, Math.min(99, current.quantity + delta));
      if (nextQty === 0) {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      }
      return { ...prev, [item.id]: { item, quantity: nextQty, notes: current.notes } };
    });
  };

  const updateDraftNotes = (itemId, notes) => {
    setDraftCart((prev) => {
      if (!prev[itemId]) return prev;
      return { ...prev, [itemId]: { ...prev[itemId], notes } };
    });
  };

  const draftList = useMemo(() => Object.values(draftCart), [draftCart]);
  const draftTotal = useMemo(
    () => draftList.reduce((sum, entry) => sum + Number(entry.item.price) * entry.quantity, 0),
    [draftList]
  );

  const submitOrder = async () => {
    if (!selectedTableId || !draftList.length) return;
    setBusyAction('submit-order');
    setError('');
    setNotice('');
    try {
      const res = await fetch(`/api/waiter/tables/${encodeURIComponent(selectedTableId)}/orders`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: draftList.map((entry) => ({
            menu_item_id: entry.item.id,
            quantity: entry.quantity,
            notes: entry.notes.trim(),
          })),
        }),
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) throw new Error(data.error || 'Could not submit order.');
      setNotice(`Order ${data.order_id} submitted and sent to the operator.`);
      setDraftCart({});
      setReviewOpen(false);
      setBuilderOpen(false);
      await Promise.all([loadTables(), loadTableDetail(selectedTableId)]);
    } catch (err) {
      setError(err.message || 'Could not submit order.');
    } finally {
      setBusyAction('');
    }
  };



const WAITER_DIETARY_TAGS = ['Non-Veg', 'Veg', 'Vegan', 'Gluten-Free'];
const EXCLUSIVE_DIETARY_TAGS = new Set(['Non-Veg', 'Veg', 'Vegan']);

const [selectedTags, setSelectedTags] = useState([]);

const handleTagToggle = (tag) => {
  setSelectedTags((prev) => {
    if (prev.includes(tag)) {
      return prev.filter((item) => item !== tag);
    }

    const next = EXCLUSIVE_DIETARY_TAGS.has(tag)
      ? prev.filter((item) => !EXCLUSIVE_DIETARY_TAGS.has(item))
      : [...prev];

    next.push(tag);
    return next;
  });
};

const parseMenuTags = (category) =>
  String(category || '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

const matchesWaiterTag = (tags, tag) => {
  if (tag === 'Non-Veg') return tags.includes('non-veg');
  if (tag === 'Vegan') return tags.includes('vegan');
  if (tag === 'Veg') return tags.includes('veg') || tags.includes('vegetarian') || tags.includes('vegan');
  if (tag === 'Gluten-Free') return tags.includes('gluten-free') || tags.includes('gf');
  return false;
};

const filteredMenu = useMemo(() => {
  const query = menuSearch.trim().toLowerCase();

  return menuItems.filter((item) => {
    if (!item.is_available) return false;
    if (query && !String(item.title).toLowerCase().includes(query)) return false;

    if (selectedTags.length > 0) {
      const tags = parseMenuTags(item.category);
      const matchesAllSelected = selectedTags.every((tag) => matchesWaiterTag(tags, tag));
      if (!matchesAllSelected) return false;
    }

    return true;
  });
}, [menuItems, menuSearch, selectedTags]);

const clearDraftSelection = () => {
    setDraftCart({});
    setReviewOpen(false);
  };

const renderTableCard = (table, showPrimaryWaiter = false) => {
    const isSelected = selectedTableId === table.id;
    const isOwner = Boolean(table.assigned_waiter_id && table.assigned_waiter_id === user?.id);
    const isAssisting = Boolean(table.assigned_waiter_id && table.assigned_waiter_id !== user?.id);
    return (
      <button
        type="button"
        key={table.id}
        className={`waiter-table-card${isSelected ? ' selected' : ''}${Boolean(table.is_temp_takeover) ? ' waiter-table-card--temp' : ''}`}
        onClick={() => selectTable(table.id)}
      >
        <div className="waiter-table-card-top">
          <div>
            <h3>{table.zone === 'Bar' ? 'Bar' : 'Table'} {table.table_number}</h3>
            <span className="waiter-table-zone">{table.zone} · Seats {table.capacity}</span>
          </div>
          <span className={`waiter-status-badge waiter-status-badge--${table.service_status}`}>
            {TABLE_STATUS_LABEL[table.service_status] || table.service_status}
          </span>
        </div>

        <div className="waiter-ownership-row">
          {isOwner ? (
            <span className="waiter-owner-pill waiter-owner-pill--mine">Primary: You</span>
          ) : isAssisting ? (
            <span className="waiter-owner-pill waiter-owner-pill--assist">Assisting · Primary: {table.assigned_waiter_name || 'Assigned'}</span>
          ) : (
            <span className="waiter-owner-pill">Unassigned</span>
          )}
        </div>
        {Boolean(table.is_temp_takeover) && <div className="waiter-temp-badge">Temporary{table.temp_previous_waiter_name ? ` · from ${table.temp_previous_waiter_name}` : ''}</div>}

        {showPrimaryWaiter && (
          <div className="waiter-table-meta">
            <div>
              <span>Primary Waiter</span>
              <strong>{table.assigned_waiter_name || 'Unassigned'}</strong>
            </div>
          </div>
        )}

        {table.ready_item_count > 0 && (
          <div className="waiter-ready-pill">
            {table.ready_item_count} {table.ready_item_count === 1 ? 'item' : 'items'} ready to serve
          </div>
        )}
      </button>
    );
  };

  const activeTable = tableDetail?.table;
  const isTempTakeover = Boolean(activeTable?.is_temp_takeover);
  const activeSession = tableDetail?.active_session;
  const activeOrders = tableDetail?.orders || [];
  const takeoverHistory = tableDetail?.takeover_history || [];
  const tableOwnedByMe = Boolean(activeTable?.assigned_waiter_id && activeTable.assigned_waiter_id === user?.id);
  const tableUnassigned = Boolean(activeTable && !activeTable.assigned_waiter_id);
  const isAssistingTable = Boolean(activeTable?.assigned_waiter_id && activeTable.assigned_waiter_id !== user?.id);
  // Any table the caller does not currently own can be taken over/claimed — with or without an
  // active booking or seated guest. Only disabled when the caller is already the primary owner.
  const canTakeOverTable = Boolean(activeTable && !tableOwnedByMe);
  const canAddOrder = activeTable && ['available', 'occupied'].includes(activeTable.service_status);
  const canRequestBill = activeTable && activeTable.service_status === 'occupied' && activeSession && activeOrders.length > 0;

  return (
    <main className="waiter-page">
      <header className="waiter-heading">
        <div>
          <p className="waiter-eyebrow">FreshBite Floor Service</p>
          <h1>Welcome, {user?.name || 'Waiter'}</h1>
          <span>Manage your assigned tables, place rounds, mark ready items served, and request bills.</span>
        </div>
        <span className="waiter-heading-pill">{myTables.length} assigned {myTables.length === 1 ? 'table' : 'tables'}</span>
      </header>

      {error && <p className="waiter-error" role="alert">{error}</p>}
      {notice && <p className="waiter-notice" role="status">{notice}</p>}

      <section className="waiter-section" aria-label="My Tables">
        <div className="waiter-section-head">
          <h2>My Tables</h2>
        </div>
        {loading ? (
          <p className="waiter-empty">Loading tables…</p>
        ) : myTables.length === 0 ? (
          <p className="waiter-empty">No tables are assigned to you yet. Browse Other Tables to assist or take over a table.</p>
        ) : (
          <div className="waiter-table-grid">{myTables.map((t) => renderTableCard(t, false))}</div>
        )}
      </section>

      <section className="waiter-section" aria-label="Other Tables">
        <div className="waiter-section-head">
          <h2>Other Tables</h2>
          <button
            type="button"
            className="waiter-toggle-btn"
            onClick={() => setShowAllTables((prev) => !prev)}
          >
            {showAllTables ? 'Hide Other Tables' : 'Show More — Other Tables'}
          </button>
        </div>
        {showAllTables && (    
          otherTables.length === 0 ? (
            <p className="waiter-empty">No other tables found.</p>
          ) : (
            <div className="waiter-table-grid">{otherTables.map((t) => renderTableCard(t, true))}</div>
          )
        )}
      </section>

      {selectedTableId && (
        <div
          className="waiter-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Selected table details"
          onClick={closeTableModal}
        >
            <section
            className="waiter-detail-panel"
            aria-label="Selected table details"
            onClick={(e) => e.stopPropagation()}
          >
            {detailLoading && !tableDetail ? (
              <p>Loading table details…</p>
            ) : activeTable ? (
              <>
                <header className={`waiter-detail-header${isTempTakeover ? ' waiter-table-card--temp' : ''}`}>
                  <div>
                    <p className="waiter-eyebrow">
                      {activeTable.zone} · Seats {activeTable.capacity} ·{' '}
                      {activeTable.assigned_waiter_id === user?.id
                        ? 'Primary Owner: You'
                        : activeTable.assigned_waiter_id
                          ? `Assisting · Primary Owner: ${activeTable.assigned_waiter_name || 'Assigned'}`
                          : 'Unassigned Table'}
                    </p>
                    <h2>
                      {activeTable.zone === 'Bar' ? 'Bar' : 'Table'} {activeTable.table_number}{' '}
                      <span className={`waiter-status-badge waiter-status-badge--${activeTable.service_status}`}>
                        {TABLE_STATUS_LABEL[activeTable.service_status] || activeTable.service_status}
                      </span>
                    </h2>
                    {isTempTakeover && <span className="waiter-temp-badge">Temporary{activeTable.temp_previous_waiter_name ? ` · from ${activeTable.temp_previous_waiter_name}` : ''}</span>}
                    {activeSession && (
                      <span>Session #{activeSession.id} · Opened {formatElapsed(activeSession.opened_at, now)} ago</span>
                    )}
                  </div>

                  <div className="waiter-detail-actions">
                    <button
                      type="button"
                      className="waiter-btn-primary"
                      disabled={!canAddOrder}
                      onClick={() => {
                        setBuilderOpen((prev) => !prev);
                        setReviewOpen(false);
                      }}
                    >
                      {builderOpen
                        ? 'Close Order Builder'
                        : isAssistingTable
                          ? (activeSession ? '+ Add Round (On Behalf)' : '+ Take Order (On Behalf)')
                          : (activeSession ? '+ Add Order Round' : '+ Start New Order')}
                    </button>
                    {!tableOwnedByMe && (
                      <button
                        type="button"
                        className="waiter-btn-takeover"
                        disabled={!canTakeOverTable || takeoverBusy}
                        title={
                          tableUnassigned
                            ? 'Claim this unassigned table as your own'
                            : 'Reassign this table to you and log the handover'
                        }
                        onClick={() => takeoverTable(activeTable.id)}
                      >
                        {takeoverBusy ? (tableUnassigned ? 'Claiming…' : 'Taking Over…') : (tableUnassigned ? 'Claim Table' : 'Take Over Table')}
                      </button>
                    )}
                    {tableOwnedByMe && isTempTakeover && (
                      <button
                        type="button"
                        className="waiter-btn-takeover"
                        disabled={takeoverBusy}
                        onClick={() => untakeoverTable(activeTable.id)}
                      >
                        {takeoverBusy ? 'Releasing…' : 'Untake Over'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="waiter-btn-bill"
                      disabled={!canRequestBill || busyAction === `bill-${activeTable.id}`}
                      onClick={() => requestBill(activeTable.id)}
                    >
                      {activeTable.service_status === 'billing' ? 'Bill Requested' : 'Request Bill / Close Table'}
                    </button>
                    <button
                      type="button"
                      className="waiter-modal-close"
                      aria-label="Close table details"
                      onClick={closeTableModal}
                    >
                      ×
                    </button>
                  </div>
                </header>

                {(!tableOwnedByMe || isTempTakeover) && (
                  <div className="waiter-takeover-panel">
                    <div className="waiter-takeover-copy">
                      <strong>Primary waiter: {activeTable.assigned_waiter_name || 'Unassigned'}</strong>
                      <span>
                        {tableUnassigned
                          ? 'Unassigned table. Take over to assign it to yourself, or take an order on behalf without claiming it.'
                          : `Assigned to ${activeTable.assigned_waiter_name || 'another waiter'}. You can take over this table or take an order on behalf.`}
                      </span>
                    </div>
                    {(canTakeOverTable || isTempTakeover) && (
                      <input
                        type="text"
                        className="waiter-takeover-note"
                        placeholder={tableOwnedByMe ? 'Optional release note…' : tableUnassigned ? 'Optional note…' : 'Optional handover note…'}
                        maxLength={255}
                        value={takeoverNote}
                        onChange={(e) => setTakeoverNote(e.target.value)}
                      />
                    )}
                  </div>
                )}

                {!canAddOrder && (
                  <p className="waiter-notice">
                    {activeTable.service_status === 'billing'
                      ? 'Billing is in progress for this table. New rounds cannot be added.'
                      : 'This table is being cleaned and must be marked available by the operator before new orders.'}
                  </p>
                )}

                <div className="waiter-rounds-list">
                  {activeOrders.length === 0 ? (
                    <p className="waiter-empty">No active orders for this table yet.</p>
                  ) : (
                    activeOrders.map((order, idx) => (
                      <article className="waiter-round-card" key={order.order_id}>
                        <div className="waiter-round-head">
                          <div>
                            <strong>Round {idx + 1}</strong>
                            <div>Placed {formatTimestamp(order.created_at)}</div>
                          </div>
                          <div>
                            <strong>{ORDER_STATUS_LABEL[order.order_status] || order.order_status}</strong> · ₹{Number(order.subtotal).toFixed(2)}
                          </div>
                        </div>

                        <div className="waiter-round-attribution">
                          <span>
                            Taken by: <strong>{order.taken_by_name || 'Customer / Legacy'}</strong>
                            {order.taken_by_role && order.taken_by_role !== 'waiter' ? ` (${order.taken_by_role})` : ''}
                          </span>
                          {order.is_on_behalf && (
                            <span className="waiter-on-behalf-badge">
                              On behalf of {order.table_owner_waiter_name || 'another waiter'}
                            </span>
                          )}
                        </div>

                        <ul className="waiter-round-items">
                          {order.items.map((item) => (
                            <li className={`waiter-round-item${item.is_cancelled ? ' waiter-round-item--cancelled' : ''}`} key={item.id}>
                              <div>
                                <strong>{item.quantity}× {item.title}</strong>
                                {item.notes && <div className="waiter-table-zone">Note: {item.notes}</div>}
                                {item.is_cancelled && <div className="waiter-cancel-detail">{item.cancel_reason ? `Reason: ${item.cancel_reason}` : ''}{item.cancelled_by_name ? `${item.cancel_reason ? ' · ' : ''}Cancelled by ${item.cancelled_by_name}` : ''}</div>}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <span className={`waiter-item-badge waiter-item-badge--${item.is_cancelled ? 'cancelled' : item.item_status}`}>
                                  {item.is_cancelled ? 'Cancelled' : ITEM_STATUS_LABEL[item.item_status] || item.item_status}
                                </span>
                                {item.item_status === 'ready' && (
                                  <button
                                    type="button"
                                    className="waiter-btn-secondary"
                                    disabled={busyAction === `serve-${item.id}`}
                                    onClick={() => markItemServed(item.id)}
                                  >
                                    Mark Served
                                  </button>
                                )}
                                {!item.is_served && item.item_status !== 'ready' && item.item_status !== 'served' && item.item_status !== 'cancelled' && !item.is_cancelled && (
                                  cancelItemId === item.id ? (
                                    <div className="waiter-cancel-form">
                                      <input aria-label={`Cancellation reason for ${item.title}`} maxLength={255} placeholder="Optional reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                                      <button type="button" className="waiter-btn-cancel" disabled={busyAction === `cancel-${item.id}`} onClick={() => cancelItem(item.id)}>{busyAction === `cancel-${item.id}` ? 'Cancelling…' : 'Confirm Cancel'}</button>
                                      <button type="button" className="waiter-btn-secondary" onClick={() => { setCancelItemId(null); setCancelReason(''); }}>Keep Item</button>
                                    </div>
                                  ) : (
                                    <button type="button" className="waiter-btn-cancel" onClick={() => { setCancelItemId(item.id); setCancelReason(''); }}>Cancel Item</button>
                                  )
                                )}
                              </div>
                            </li>
                          ))}
                        </ul>
                      </article>
                    ))
                  )}
                </div>

                {takeoverHistory.length > 0 && (
                  <details className="waiter-takeover-history">
                    <summary>
                      Recent Table Handovers ({takeoverHistory.length})
                    </summary>
                    <ul>
                      {takeoverHistory.map((log) => (
                        <li key={log.id}>
                          <div>
                            <strong>{log.new_waiter_name || 'Waiter'}</strong>
                            {log.previous_waiter_name
                              ? ` took over from ${log.previous_waiter_name}`
                              : ' was assigned to this table'}
                            {log.shift_code ? ` · ${formatShiftDescription(log.shift_code)}` : ''}
                          </div>
                          {log.note && <div className="waiter-table-zone">Note: {log.note}</div>}
                          <span className="waiter-takeover-time">
                            {formatTimestamp(log.created_at)}
                            {log.acted_by_name && log.acted_by_name !== log.new_waiter_name
                              ? ` · logged by ${log.acted_by_name}`
                              : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}

                {draftList.length > 0 && (
                      <div className="waiter-review-box">
                        {!reviewOpen ? (
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                        <strong>{draftList.reduce((s, e) => s + e.quantity, 0)} items selected · ₹{draftTotal.toFixed(2)}</strong>
                        <div style={{ display: 'flex', gap: '0.65rem', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="waiter-btn-secondary"
                            onClick={clearDraftSelection}
                          >
                            Clear Selection
                          </button>
                          <button
                            type="button"
                            className="waiter-btn-primary"
                            onClick={() => setReviewOpen(true)}
                          >
                            Review Order Before Submitting
                          </button>
                        </div>
                      </div>
                        ) : (
                          <>
                            <h4>Pre-Submission Review · {activeTable.zone === 'Bar' ? 'Bar' : 'Table'} {activeTable.table_number}</h4>
                            <p className="waiter-table-zone">
                              {activeSession
                                ? `Adding a separate order round to existing open Session #${activeSession.id}.`
                                : 'Starting a new dining session (table will transition from Available to Occupied).'}
                            </p>
                            <ul className="waiter-round-items">
                              {draftList.map((entry) => (
                                <li className="waiter-round-item" key={entry.item.id}>
                                  <div>
                                    <strong>{entry.quantity}× {entry.item.title}</strong>
                                    {entry.notes && <div className="waiter-table-zone">Note: {entry.notes}</div>}
                                  </div>
                                  <strong>₹{(Number(entry.item.price) * entry.quantity).toFixed(2)}</strong>
                                </li>
                              ))}
                            </ul>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.85rem', gap: '0.65rem', flexWrap: 'wrap' }}>
                              <strong>Round Total: ₹{draftTotal.toFixed(2)}</strong>
                              <div style={{ display: 'flex', gap: '0.65rem' }}>
                                <button type="button" className="waiter-btn-secondary" onClick={() => setReviewOpen(false)}>
                                  Back to Edit
                                </button>
                                <button
                                  type="button"
                                  className="waiter-btn-primary"
                                  disabled={busyAction === 'submit-order'}
                                  onClick={submitOrder}
                                >
                                  {busyAction === 'submit-order' ? 'Submitting…' : 'Confirm & Send Order'}
                                </button>
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                {builderOpen && canAddOrder && (
                  <div className="waiter-order-builder">
                    <h3>
                      {activeSession
                        ? `Add Order Round to Session #${activeSession.id}`
                        : `Start New Dining Session for Table ${activeTable.table_number}`}
                    </h3>

                    <div className="waiter-builder-controls">
                      <input
                        type="search"
                        placeholder="Search menu items…"
                        value={menuSearch}
                        onChange={(e) => setMenuSearch(e.target.value)}
                      />
                      <div className="waiter-cat-tabs" role="group" aria-label="Dietary filters">
                        {WAITER_DIETARY_TAGS.map((tag) => {
                          const isSelected = selectedTags.includes(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              aria-pressed={isSelected}
                              className={isSelected ? 'selected' : ''}
                              onClick={() => handleTagToggle(tag)}
                            >
                              {tag}
                            </button>
                          );
                        })}
                        {selectedTags.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelectedTags([])}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="waiter-menu-grid">
                      {filteredMenu.map((item) => {
                        const entry = draftCart[item.id];
                        const qty = entry?.quantity || 0;
                        const available = Boolean(item.is_available);
                        return (
                          <div className="waiter-menu-card" key={item.id}>
                            <div>
                              <strong>{item.title}</strong>
                              <div className="waiter-table-zone">{item.category} · ₹{Number(item.price).toFixed(2)}</div>
                            </div>
                            <div className="waiter-menu-card-qty">
                              {/* <span>{available ? 'Available' : 'Sold Out'}</span> */}
                              <div className="waiter-qty-stepper">
                                <button type="button" disabled={!available || qty === 0} onClick={() => updateDraftQty(item, -1)}>&minus;</button>
                                <strong>{qty}</strong>
                                <button type="button" disabled={!available} onClick={() => updateDraftQty(item, 1)}>+</button>
                              </div>
                            </div>
                            {qty > 0 && (
                              <input
                                type="text"
                                className="waiter-note-input"
                                placeholder="Special instructions / notes…"
                                value={entry.notes}
                                maxLength={500}
                                onChange={(e) => updateDraftNotes(item.id, e.target.value)}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>

                    
                  </div>
                )}
              </>
            ) : null}
          </section>
        </div>
      )}
    </main>
  );
}
