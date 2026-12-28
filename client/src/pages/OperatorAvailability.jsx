import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';
import '../assets/style/operator.css';

const isAvailable = (item) => Boolean(Number(item.is_available));

export default function OperatorAvailability() {
  const { token, handleAuthFailure } = useContext(AuthContext);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [busyId, setBusyId] = useState('');

  const loadItems = useCallback(async () => {
    try {
      const response = await fetch('/api/menu');
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not load menu items.');
      setItems(Array.isArray(data) ? data : []);
      setError('');
    } catch (loadError) {
      setError(loadError.message || 'Could not load menu items.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadItems(); }, [loadItems]);

  const toggleAvailability = async (item) => {
    setBusyId(item.id);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/menu/${encodeURIComponent(item.id)}/availability`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ is_available: !isAvailable(item) }),
      });
      if (handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not update availability.');
      const nextAvailable = Boolean(data.is_available);
      setItems((current) => current.map((entry) => (
        entry.id === item.id ? { ...entry, is_available: nextAvailable ? 1 : 0 } : entry
      )));
      setNotice(`${item.title} is now ${nextAvailable ? 'Available' : 'Sold Out'}.`);
    } catch (toggleError) {
      setError(toggleError.message || 'Could not update availability.');
    } finally {
      setBusyId('');
    }
  };

  const categories = useMemo(() => {
    const found = new Set();
    items.forEach((item) => {
      String(item.category || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
        .forEach((value) => found.add(value));
    });
    return ['All', ...Array.from(found).sort()];
  }, [items]);

  const filteredItems = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter((item) => {
      const itemCategories = String(item.category || '')
        .split(',')
        .map((value) => value.trim());
      const matchesCategory = category === 'All' || itemCategories.includes(category);
      const matchesSearch = !term
        || String(item.title || '').toLowerCase().includes(term)
        || String(item.category || '').toLowerCase().includes(term);
      return matchesCategory && matchesSearch;
    });
  }, [category, items, search]);

  const soldOutCount = items.filter((item) => !isAvailable(item)).length;

  return (
    <main className="operator-page">
      <header className="operator-heading">
        <div>
          <p>FreshBite Menu Controls</p>
          <h1>Item Availability</h1>
          <span>Mark dishes sold out or available so customers see live menu status.</span>
        </div>
        <strong>{soldOutCount} sold out</strong>
      </header>

      {error && <p className="operator-error" role="alert">{error}</p>}
      {notice && <p className="operator-notice" role="status">{notice}</p>}

      <section className="operator-availability-toolbar" aria-label="Filter menu items">
        <label className="operator-availability-field">
          <span>Search items</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by name or category"
          />
        </label>
        <label className="operator-availability-field">
          <span>Category</span>
          <select value={category} onChange={(event) => setCategory(event.target.value)}>
            {categories.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
      </section>

      {loading ? (
        <p className="operator-empty">Loading menu items…</p>
      ) : filteredItems.length === 0 ? (
        <p className="operator-empty">
          {items.length === 0 ? 'No menu items available.' : 'No menu items match your filters.'}
        </p>
      ) : (
        <section className="operator-availability-grid" aria-label="Menu item availability">
          {filteredItems.map((item) => {
            const available = isAvailable(item);
            return (
              <article className="operator-availability-card" key={item.id}>
                <div className="operator-availability-info">
                  <strong>{item.title}</strong>
                  <span>{item.category || 'Uncategorized'}</span>
                </div>
                <button
                  type="button"
                  className={available ? 'available' : 'unavailable'}
                  aria-pressed={available}
                  disabled={busyId === item.id}
                  onClick={() => toggleAvailability(item)}
                >
                  {busyId === item.id ? 'Saving…' : available ? 'Available' : 'Sold Out'}
                </button>
              </article>
            );
          })}
        </section>
      )}
    </main>
  );
}
