import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';
import { assignmentHistoryCsv, groupAssignmentHistory, normalizeAssignmentHistory } from '../utils/assignmentHistoryGrouping';
import '../assets/style/menu.css';
import '../assets/style/tableAssignments.css';

const ACTION_LABEL = {
  assign: 'Assigned',
  reassign: 'Reassigned',
  unassign: 'Unassigned',
  bulk_assign: 'Bulk Assigned',
};

const formatTime = (value) => {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
};

const ZONE_OPTIONS = ['Patio', 'Indoor', 'Bar'];

const tableLabel = (zone, tableNumber) => `${zone === 'Bar' ? 'Bar' : 'Table'} ${tableNumber}`;
const displayStatus = (status) => {
  const value = String(status || '').trim();
  const normalized = value.toLowerCase();
  if (['available', 'free'].includes(normalized)) return 'Free';
  if (['booked', 'reserved', 'reservation'].includes(normalized)) return 'Reserved';
  if (['occupied', 'billing', 'cleaning'].includes(normalized)) return 'Occupied';
  return value || '—';
};

const statusSlug = (status) => (
  String(status || 'unknown').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown'
);

export default function AdminTableAssignments({ token }) {
  const { handleAuthFailure } = useContext(AuthContext);
  const [waiters, setWaiters] = useState([]);
  const [unassignedTables, setUnassignedTables] = useState([]);
  const [allTables, setAllTables] = useState([]);
  const [assignmentHistory, setAssignmentHistory] = useState([]);
  const [statusHistory, setStatusHistory] = useState([]);
  const [orderActivity, setOrderActivity] = useState([]);
  const [auditTableFilter, setAuditTableFilter] = useState('');
  const [historyPivot, setHistoryPivot] = useState('waiter');
  const [historyDate, setHistoryDate] = useState('');
  const [historyShift, setHistoryShift] = useState('');
  const [reassignmentsOnly, setReassignmentsOnly] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [groupsExpanded, setGroupsExpanded] = useState(true);
  const [selectedTableIds, setSelectedTableIds] = useState([]);
  const [bulkWaiterId, setBulkWaiterId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [primaryTab, setPrimaryTab] = useState('assignments');
  const [auditSubTab, setAuditSubTab] = useState('history');
  const [zoneFilter, setZoneFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const loadData = useCallback(async () => {
    try {
      const auditQuery = auditTableFilter
        ? `?table_id=${encodeURIComponent(auditTableFilter)}&limit=30`
        : '?limit=30';
      const [assignRes, historyRes, auditRes] = await Promise.all([
        fetch('/api/tables/admin/assignments', { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`/api/tables/admin/assignment-history?limit=25&page=${historyPage}${auditTableFilter ? `&table_id=${encodeURIComponent(auditTableFilter)}` : ''}${historyDate ? `&date=${encodeURIComponent(historyDate)}` : ''}${historyShift ? `&shift=${encodeURIComponent(historyShift)}` : ''}`, { headers: { Authorization: `Bearer ${token}` } }),
        fetch(`/api/tables/admin/audit${auditQuery}`, { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      if (handleAuthFailure(assignRes) || handleAuthFailure(historyRes) || handleAuthFailure(auditRes)) return;

      const [assignData, historyData, auditData] = await Promise.all([
        readJsonResponse(assignRes),
        readJsonResponse(historyRes),
        readJsonResponse(auditRes),
      ]);
      if (!assignRes.ok) throw new Error(assignData.error || 'Could not load table assignments.');
      if (!historyRes.ok) throw new Error(historyData.error || 'Could not load assignment history.');
      if (!auditRes.ok) throw new Error(auditData.error || 'Could not load audit logs.');

      setWaiters(Array.isArray(assignData.waiters) ? assignData.waiters : []);
      setUnassignedTables(Array.isArray(assignData.unassigned_tables) ? assignData.unassigned_tables : []);
      setAllTables(Array.isArray(assignData.tables) ? assignData.tables : []);
      const incomingHistory = Array.isArray(historyData.history) ? historyData.history : [];
      setAssignmentHistory((previous) => historyPage > 1 ? [...previous, ...incomingHistory] : incomingHistory);
      setHistoryHasMore(Boolean(historyData.pagination?.page < historyData.pagination?.totalPages));
      setStatusHistory(Array.isArray(auditData.status_history) ? auditData.status_history : []);
      setOrderActivity(Array.isArray(auditData.order_activity) ? auditData.order_activity : []);
      setError('');
    } catch (err) {
      setError(err.message || 'Could not load assignment data.');
    } finally {
      setLoading(false);
    }
  }, [auditTableFilter, handleAuthFailure, historyDate, historyPage, historyShift, token]);

  useEffect(() => {
    loadData();
  }, [loadData]);


  const toggleTableSelection = (tableId) => {
    setSelectedTableIds((prev) => (
      prev.includes(tableId) ? prev.filter((id) => id !== tableId) : [...prev, tableId]
    ));
  };

  const assignSingleTable = async (tableId, waiterId) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch(`/api/tables/${encodeURIComponent(tableId)}/assign-waiter`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ waiter_id: waiterId || null }),
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) throw new Error(data.error || 'Could not update table assignment.');
      setNotice(data.message || 'Table assignment updated.');
      await loadData();
    } catch (err) {
      setError(err.message || 'Could not update table assignment.');
    } finally {
      setBusy(false);
    }
  };

  const applyBulkAssignment = async () => {
    setNotice('');
    if (!selectedTableIds.length) {
      setError('Select at least one table for bulk assignment.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/tables/admin/assignments/bulk', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          table_ids: selectedTableIds,
          waiter_id: bulkWaiterId || null,
        }),
      });
      if (handleAuthFailure(res)) return;
      const data = await readJsonResponse(res);
      if (!res.ok) throw new Error(data.error || 'Bulk assignment failed.');
      setNotice(data.message || 'Bulk assignment completed.');
      setSelectedTableIds([]);
      await loadData();
    } catch (err) {
      setError(err.message || 'Bulk assignment failed.');
    } finally {
      setBusy(false);
    }
  };

  const query = searchQuery.trim().toLowerCase();
  const textIncludes = (value) => String(value ?? '').toLowerCase().includes(query);
  const tableMatchesText = (table) => (
    textIncludes(tableLabel(table.zone, table.table_number))
    || textIncludes(table.zone)
    || textIncludes(table.table_number)
  );

  const filteredUnassigned = useMemo(() => unassignedTables.filter((table) => {
    if (zoneFilter && table.zone !== zoneFilter) return false;
    return !query || tableMatchesText(table);
  }), [unassignedTables, zoneFilter, query]);

  const waiterCards = useMemo(() => waiters.map((waiter) => {
    const selfMatch = !query || textIncludes(waiter.name) || textIncludes(waiter.email);
    const tables = (waiter.tables || []).filter((table) => {
      if (zoneFilter && table.zone !== zoneFilter) return false;
      return selfMatch || tableMatchesText(table);
    });
    const visible = tables.length > 0 || (selfMatch && !query && !zoneFilter);
    return { waiter, tables, visible };
  }).filter((entry) => entry.visible), [waiters, zoneFilter, query]);

  const totalTables = allTables.length;
  const unassignedCount = unassignedTables.length;
  const waiterCount = waiters.length;
  const selectedCount = selectedTableIds.length;
  const normalizedHistory = useMemo(() => normalizeAssignmentHistory(assignmentHistory), [assignmentHistory]);
  const historyDates = [...new Set(normalizedHistory.map((entry) => entry.date).filter((date) => date !== 'Undated'))].sort().reverse();
  const filteredHistory = normalizedHistory.filter((entry) => (!historyDate || entry.date === historyDate)
    && (!historyShift || entry.shift === historyShift) && (!reassignmentsOnly || entry.isReassignment));
  const historyGroups = useMemo(() => groupAssignmentHistory(filteredHistory, historyPivot), [filteredHistory, historyPivot]);
  const historyFiltersActive = Boolean(historyDate || historyShift || reassignmentsOnly);
  const exportHistory = () => {
    if (!filteredHistory.length) { setNotice('No assignment history rows match the current filters to export.'); return; }
    const blob = new Blob([assignmentHistoryCsv(filteredHistory, historyPivot)], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'assignment-history.csv';
    link.click();
    URL.revokeObjectURL(url);
    setNotice(`Exported ${filteredHistory.length} assignment history row(s).`);
  };
  const loadMoreHistory = () => setHistoryPage((page) => page + 1);
  const renderEntry = (entry) => (
    <article className="ta-history-entry" key={entry._key}>
      <div className="ta-history-entry-head"><strong>{entry.tableText}</strong><span>{ACTION_LABEL[entry.action] || entry.action || 'Assignment'}{entry.is_active ? ' (Active)' : ''}</span>{entry.isReassignment && <span className="ta-reassignment-pill">Reassignment</span>}{entry.shiftInferred && <span className="ta-estimate">Est.</span>}</div>
      <div className="ta-history-entry-meta"><span>{entry.waiterText}</span>{entry.previous_waiter_name && <span>{entry.previous_waiter_name}&rarr;{entry.waiterText}</span>}{entry.note && <span>{entry.note}</span>}<span>Assigned by {entry.assigned_by_name || entry.acted_by_name || 'System'}</span><time>{formatTime(entry.assigned_at || entry.created_at)}</time></div>
    </article>
  );
  const renderBucket = (entries, title) => entries.length > 0 && <section className={title === 'Reassignments & Handovers' ? 'ta-history-subsection is-reassignment' : 'ta-history-subsection'} key={title}><h5>{title} <span className="ta-count">{entries.length}</span></h5>{entries.map(renderEntry)}</section>;

  return (
    <section className="sidebar-card admin-employees-card ta-card">
      <header className="employee-management-heading">
        <div>
          <p className="admin-eyebrow">Floor Ownership</p>
          <h2>Waiter &amp; Table Assignments</h2>
          <p>Assign primary waiters to tables, reassign or unassign tables, and inspect status &amp; order audit trails.</p>
        </div>
      </header>

      {notice && <p className="employee-notice" role="status">{notice}</p>}
      {error && <p className="employee-error" role="alert">{error}</p>}

      {loading ? (
        <p role="status">Loading table assignments…</p>
      ) : (
        <>
          <div className="ta-kpi-strip">
            <div className="ta-kpi">
              <span className="ta-kpi-label">Total Tables</span>
              <span className="ta-kpi-value">{totalTables}</span>
            </div>
            <div className="ta-kpi">
              <span className="ta-kpi-label">Unassigned</span>
              <span className="ta-kpi-value">{unassignedCount}</span>
            </div>
            <div className="ta-kpi">
              <span className="ta-kpi-label">Waiters</span>
              <span className="ta-kpi-value">{waiterCount}</span>
            </div>
            <div className={`ta-kpi${selectedCount > 0 ? ' ta-kpi--accent' : ''}`}>
              <span className="ta-kpi-label">Selected</span>
              <span className="ta-kpi-value">{selectedCount}</span>
            </div>
          </div>

          <div className="ta-tabs" role="tablist" aria-label="Assignment views">
            <button
              type="button"
              role="tab"
              aria-selected={primaryTab === 'assignments'}
              className={`ta-tab${primaryTab === 'assignments' ? ' is-active' : ''}`}
              onClick={() => setPrimaryTab('assignments')}
            >
              Assignments
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={primaryTab === 'audit'}
              className={`ta-tab${primaryTab === 'audit' ? ' is-active' : ''}`}
              onClick={() => setPrimaryTab('audit')}
            >
              Audit Logs
            </button>
          </div>

          {primaryTab === 'assignments' && (
            <>
              <div className="ta-filter-bar">
                <select
                  className="admin-control-select ta-zone-filter"
                  value={zoneFilter}
                  onChange={(e) => setZoneFilter(e.target.value)}
                  aria-label="Filter by zone"
                >
                  <option value="">All zones</option>
                  {ZONE_OPTIONS.map((zone) => (
                    <option key={zone} value={zone}>{zone}</option>
                  ))}
                </select>
                <input
                  type="search"
                  className="ta-search-input"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search table number, zone, or waiter name/email"
                  aria-label="Search tables and waiters"
                />
                {selectedCount > 0 && (
                  <button type="button" className="ta-clear-btn" onClick={() => setSelectedTableIds([])}>
                    Clear Selection
                  </button>
                )}
              </div>

              {selectedCount > 0 && (
                <div className="ta-bulk-bar is-active">
                  <strong>Bulk Assign ({selectedCount} selected)</strong>
                  <select
                    className="admin-control-select ta-bulk-select"
                    value={bulkWaiterId}
                    onChange={(e) => setBulkWaiterId(e.target.value)}
                    aria-label="Bulk assignment waiter"
                  >
                    <option value="">Unassign selected tables</option>
                    {waiters.map((w) => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-primary ta-bulk-apply"
                    disabled={busy}
                    onClick={applyBulkAssignment}
                  >
                    Apply Bulk Assignment
                  </button>
                </div>
              )}

              {unassignedCount === 0 ? (
                <p className="ta-banner">All tables have a primary waiter assigned.</p>
              ) : (
                <section className="ta-section">
                  <h3 className="ta-section-title">
                    Unassigned Tables
                    <span className="ta-count">{filteredUnassigned.length}</span>
                  </h3>
                  {filteredUnassigned.length === 0 ? (
                    <p className="ta-empty">No unassigned tables match the current filters.</p>
                  ) : (
                    <div className="employee-table-wrap">
                      <table className="employee-table">
                        <thead>
                          <tr>
                            <th>Select</th>
                            <th>Table</th>
                            <th>Zone</th>
                            <th>Status</th>
                            <th>Assign Waiter</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredUnassigned.map((t) => (
                            <tr key={t.id}>
                              <td>
                                <input
                                  type="checkbox"
                                  checked={selectedTableIds.includes(t.id)}
                                  onChange={() => toggleTableSelection(t.id)}
                                  aria-label={`Select ${tableLabel(t.zone, t.table_number)}, unassigned`}
                                />
                              </td>
                              <td>{tableLabel(t.zone, t.table_number)}</td>
                              <td>{t.zone} (Seats {t.capacity})</td>
                              <td>
                                <span className={`ta-status-badge ta-status-${statusSlug(t.service_status)}`}>
                                  {displayStatus(t.service_status)}
                                </span>
                              </td>
                              <td>
                                <select
                                  className="admin-control-select"
                                  value=""
                                  disabled={busy}
                                  onChange={(e) => assignSingleTable(t.id, e.target.value)}
                                >
                                  <option value="">Select waiter…</option>
                                  {waiters.map((w) => (
                                    <option key={w.id} value={w.id}>{w.name}</option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}

              {waiterCount === 0 ? (
                <p className="ta-empty">No waiter accounts exist yet. Create a waiter under Employee Management first.</p>
              ) : (
                <section className="ta-section">
                  <h3 className="ta-section-title">
                    Waiter Cards
                    <span className="ta-count">{waiterCards.length}</span>
                  </h3>
                  {waiterCards.length === 0 ? (
                    <p className="ta-empty">No waiters match the current filters.</p>
                  ) : (
                    <div className="ta-waiter-grid">
                      {waiterCards.map(({ waiter, tables }) => (
                        <article className="ta-waiter-card" key={waiter.id}>
                          <header className="ta-waiter-head">
                            <div>
                              <p className="ta-waiter-name">{waiter.name}</p>
                              <p className="ta-waiter-email">{waiter.email}</p>
                            </div>
                            <span className="ta-count">{tables.length}</span>
                          </header>
                          {tables.length === 0 ? (
                            <p className="ta-empty">No tables assigned to {waiter.name}.</p>
                          ) : (
                            <ul className="ta-table-list">
                              {tables.map((t) => (
                                <li className="ta-table-row" key={t.id}>
                                  <label className="ta-table-main">
                                    <input
                                      type="checkbox"
                                      checked={selectedTableIds.includes(t.id)}
                                      onChange={() => toggleTableSelection(t.id)}
                                      aria-label={`Select ${tableLabel(t.zone, t.table_number)}, assigned to ${waiter.name}`}
                                    />
                                    <span className="ta-table-label">{tableLabel(t.zone, t.table_number)}</span>
                                    <span className="ta-table-meta">{t.zone} · Seats {t.capacity}</span>
                                    <span className={`ta-status-badge ta-status-${statusSlug(t.service_status)}`}>
                                      {displayStatus(t.service_status)}
                                    </span>
                                  </label>
                                  <div className="employee-actions ta-row-actions">
                                    <select
                                      className="admin-control-select"
                                      value={waiter.id}
                                      disabled={busy}
                                      onChange={(e) => assignSingleTable(t.id, e.target.value)}
                                    >
                                      <option value="">Unassigned</option>
                                      {waiters.map((w) => (
                                        <option key={w.id} value={w.id}>{w.name}</option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      className="employee-delete"
                                      disabled={busy}
                                      onClick={() => assignSingleTable(t.id, null)}
                                    >
                                      Unassign
                                    </button>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {primaryTab === 'audit' && (
            <section className="ta-section">
              <div className="ta-audit-head">
                <h3 className="ta-section-title">Table Audit Logs</h3>
                <select
                  className="admin-control-select ta-audit-filter"
                  value={auditTableFilter}
                  onChange={(e) => { setHistoryPage(1); setAuditTableFilter(e.target.value); }}
                  aria-label="Filter audit logs by table"
                >
                  <option value="">All tables</option>
                  {allTables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {tableLabel(t.zone, t.table_number)} ({t.zone})
                    </option>
                  ))}
                </select>
              </div>

              <div className="ta-subtabs" role="tablist" aria-label="Audit log views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={auditSubTab === 'history'}
                  className={`ta-subtab${auditSubTab === 'history' ? ' is-active' : ''}`}
                  onClick={() => setAuditSubTab('history')}
                >
                  Assignment History
                  {/* <span className="ta-subtab-count">{assignmentHistory.length}</span> */}
                </button>
                {/*
                <button
                  type="button"
                  role="tab"
                  aria-selected={auditSubTab === 'status'}
                  className={`ta-subtab${auditSubTab === 'status' ? ' is-active' : ''}`}
                  onClick={() => setAuditSubTab('status')}
                >
                  Status Transitions
                  <span className="ta-subtab-count">{statusHistory.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={auditSubTab === 'orders'}
                  className={`ta-subtab${auditSubTab === 'orders' ? ' is-active' : ''}`}
                  onClick={() => setAuditSubTab('orders')}
                >
                  Order Activity
                  <span className="ta-subtab-count">{orderActivity.length}</span>
                </button>
                */}
              </div>

              {auditSubTab === 'history' && (
                <>
                  <div className="ta-history-toolbar">
                    <label>Arrange by <select className="admin-control-select" value={historyPivot} onChange={(e) => setHistoryPivot(e.target.value)}><option value="waiter">By Waiter</option><option value="table">By Table</option><option value="date">By Date</option><option value="shift">By Shift</option></select></label>
                    <label>Date <select className="admin-control-select" value={historyDate} onChange={(e) => { setHistoryPage(1); setHistoryDate(e.target.value); }}><option value="">All dates</option>{historyDates.map((date) => <option key={date} value={date}>{date}</option>)}</select></label>
                    <label>Shift <select className="admin-control-select" value={historyShift} onChange={(e) => { setHistoryPage(1); setHistoryShift(e.target.value); }}><option value="">All shifts</option><option value="lunch">Lunch</option><option value="dinner">Dinner</option></select></label>
                    <label className="ta-history-toggle"><input type="checkbox" checked={reassignmentsOnly} onChange={(e) => setReassignmentsOnly(e.target.checked)} /> Reassignments only</label>
                    <button type="button" className="ta-clear-btn" onClick={exportHistory}>Export CSV</button>
                    <button type="button" className="ta-clear-btn" onClick={() => setGroupsExpanded((value) => !value)}>{groupsExpanded ? 'Collapse all' : 'Expand all'}</button>
                    {historyFiltersActive && <button type="button" className="ta-clear-btn" onClick={() => { setHistoryDate(''); setHistoryShift(''); setReassignmentsOnly(false); }}>Reset filters</button>}
                  </div>
                  {assignmentHistory.length === 0 ? <p className="ta-empty ta-history-empty">No assignment history recorded yet.</p> : filteredHistory.length === 0 ? <p className="ta-empty ta-history-empty">No entries match the selected filters.</p> : (
                    <div className="ta-history-groups">
                      {historyPivot === 'waiter' && historyGroups.map((waiter) => <details className="ta-history-card" key={waiter.key} open={groupsExpanded}><summary><strong>{waiter.label}</strong><span className="ta-history-summary">{waiter.entries.length} entries · {waiter.entries.filter((e) => e.isReassignment).length} reassignments · {waiter.entries.filter((e) => e.isUnassign).length} unassignments</span></summary>{waiter.dates.map((date) => <section className="ta-history-date" key={date.key}><h4>{date.label}</h4>{date.shifts.map((shift) => <div className="ta-history-shift" key={shift.key}><h5>{shift.label}</h5>{renderBucket(shift.assignments, 'Assignments')}{renderBucket(shift.reassignments, 'Reassignments & Handovers')}</div>)}</section>)}</details>)}
                      {historyPivot === 'table' && historyGroups.map((table) => <details className="ta-history-card" key={table.key} open={groupsExpanded}><summary><strong>{table.label}</strong><span className="ta-history-summary">{table.entries.length} entries · {table.entries.filter((e) => e.isReassignment).length} reassignments · {table.entries.filter((e) => e.isUnassign).length} unassignments</span></summary>{table.dates.map((date) => <section className="ta-history-date" key={date.key}><h4>{date.label}</h4>{date.shifts.map((shift) => <div className="ta-history-shift" key={shift.key}><h5>{shift.label}</h5>{shift.entries.map(renderEntry)}</div>)}</section>)}</details>)}
                      {historyPivot === 'date' && historyGroups.map((date) => <details className="ta-history-card" key={date.key} open={groupsExpanded}><summary><strong>{date.label}</strong><span className="ta-history-summary">{date.entries.length} entries · {date.entries.filter((e) => e.isReassignment).length} reassignments · {date.entries.filter((e) => e.isUnassign).length} unassignments</span></summary>{date.shifts.map((shift) => <section className="ta-history-shift" key={shift.key}><h4>{shift.label}</h4>{shift.waiters.map((waiter) => <div className="ta-history-nested" key={waiter.key}><h5>{waiter.label}</h5>{waiter.entries.map(renderEntry)}</div>)}</section>)}</details>)}
                      {historyPivot === 'shift' && historyGroups.map((shift) => <details className="ta-history-card" key={shift.key} open={groupsExpanded}><summary><strong>{shift.label}</strong><span className="ta-history-summary">{shift.entries.length} entries · {shift.entries.filter((e) => e.isReassignment).length} reassignments · {shift.entries.filter((e) => e.isUnassign).length} unassignments</span></summary>{shift.dates.map((date) => <section className="ta-history-date" key={date.key}><h4>{date.label}</h4>{date.waiters.map((waiter) => <div className="ta-history-nested" key={waiter.key}><h5>{waiter.label}</h5>{waiter.entries.map(renderEntry)}</div>)}</section>)}</details>)}
                    </div>
                  )}
                  {historyHasMore && <button type="button" className="ta-history-load-more" onClick={loadMoreHistory}>Load more history</button>}
                </>
              )}

              {/* Temporarily hidden pending audit-view review.
              {auditSubTab === 'status' && (
                <div className="employee-table-wrap">
                  <table className="employee-table">
                    <thead>
                      <tr>
                        <th>Table</th>
                        <th>Transition</th>
                        <th>Reason</th>
                        <th>Changed By</th>
                        <th>Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {statusHistory.length === 0 ? (
                        <tr><td colSpan={5}>No table status transitions recorded yet.</td></tr>
                      ) : (
                        statusHistory.map((row) => (
                          <tr key={row.id}>
                            <td>{tableLabel(row.table_zone, row.table_number)}</td>
                            <td>{row.previous_status || '—'} → <strong>{row.new_status}</strong></td>
                            <td>{row.reason || '—'}</td>
                            <td>{row.changed_by_name ? `${row.changed_by_name} (${row.changed_by_role})` : 'System'}</td>
                            <td>{formatTime(row.changed_at)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {auditSubTab === 'orders' && (
                <div className="employee-table-wrap">
                  <table className="employee-table">
                    <thead>
                      <tr>
                        <th>Event</th>
                        <th>Table</th>
                        <th>Actor</th>
                        <th>Time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orderActivity.length === 0 ? (
                        <tr><td colSpan={4}>No order activity events recorded yet.</td></tr>
                      ) : (
                        orderActivity.map((row) => (
                          <tr key={row.id}>
                            <td><strong>{row.event_type}</strong></td>
                            <td>{row.table_number ? tableLabel(row.table_zone, row.table_number) : '—'}</td>
                            <td>{row.actor_name ? `${row.actor_name} (${row.actor_role})` : (row.actor_role || 'System')}</td>
                            <td>{formatTime(row.created_at)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
              */}
            </section>
          )}
        </>
      )}
    </section>
  );
}
