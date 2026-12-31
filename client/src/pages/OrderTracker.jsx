import AssetIcon from '../components/AssetIcon.jsx';
import { Fragment, useState, useEffect, useContext, useMemo } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { GoogleMap, InfoWindow, OverlayView, Polyline, useLoadScript } from '@react-google-maps/api';
import restaurantIcon from '../assets/icons/restaurant-icon.svg';
import deliveryBikeIcon from '../assets/icons/food-bike-delivery-icon.svg';
import homeIcon from '../assets/icons/home-icon.svg';
import { AuthContext } from '../context/AuthContext';
import { readJsonResponse } from '../utils/readJsonResponse';
import { daySequenceLabels, timestampFor } from '../utils/dailySequenceLabels';
import { announceDeliveryArrival, DELIVERY_TRIP_DURATION_MS, ensureDeliveryTripStarted, readDeliveryTrip } from '../utils/deliveryTrip';
import '../assets/style/profile.css';

const miramarLocation = [15.4800, 73.8080];
const ORDER_ISSUE_TAGS = ['Order not delivered', 'Missing/destroyed one or more item', 'Wrong order'];
const ORDER_ISSUE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function canReportOrderIssue(createdAt, now = Date.now()) {
  const placedAt = new Date(createdAt).getTime();
  return Number.isFinite(placedAt) && now - placedAt < ORDER_ISSUE_WINDOW_MS;
}

function DeliveryMap({ destination, address, showDriver, tripStartedAt, orderId }) {
  const { isLoaded, loadError } = useLoadScript({
    googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY,
  });
  const [map, setMap] = useState(null);
  const [routePath, setRoutePath] = useState([]);
  const [routeError, setRouteError] = useState('');
  const [driver, setDriver] = useState({ lat: miramarLocation[0], lng: miramarLocation[1] });
  const origin = { lat: miramarLocation[0], lng: miramarLocation[1] };
  const target = { lat: destination[0], lng: destination[1] };

  useEffect(() => {
    if (!isLoaded || !map) return undefined;
    let cancelled = false;
    setRoutePath([]);
    setRouteError('');
    (async () => {
      try {
        const { Route } = await window.google.maps.importLibrary('routes');
        const result = await Route.computeRoutes({
          origin,
          destination: target,
          travelMode: 'DRIVING',
          fields: ['path', 'viewport'],
        });
        const points = result.routes?.[0]?.path?.map((point) => ({ lat: point.lat, lng: point.lng })) || [];
        if (cancelled) return;
        if (!points.length) throw new Error('No driving route was returned.');
        setRoutePath(points);
        const bounds = new window.google.maps.LatLngBounds();
        points.forEach((point) => bounds.extend(point));
        map.fitBounds(bounds, 36);
      } catch {
        if (!cancelled) setRouteError('A road route could not be calculated for this delivery location.');
      }
    })();
    return () => { cancelled = true; };
  }, [isLoaded, map, destination[0], destination[1]]);

  useEffect(() => {
    if (!showDriver || !tripStartedAt || routePath.length < 2) {
      setDriver(routePath[0] || origin);
      return undefined;
    }
    const cumulative = [0];
    for (let i = 1; i < routePath.length; i += 1) {
      const a = routePath[i - 1];
      const b = routePath[i];
      const rad = Math.PI / 180;
      const dLat = (b.lat - a.lat) * rad;
      const dLng = (b.lng - a.lng) * rad;
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
      cumulative.push(cumulative[i - 1] + 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)));
    }
    const total = cumulative[cumulative.length - 1];
    const duration = DELIVERY_TRIP_DURATION_MS;
    const positionAt = (progress) => {
      const distance = total * progress;
      let index = cumulative.findIndex((value) => value >= distance);
      if (index < 1) index = 1;
      const segmentStart = cumulative[index - 1];
      const segmentLength = cumulative[index] - segmentStart || 1;
      const part = Math.min(Math.max((distance - segmentStart) / segmentLength, 0), 1);
      const a = routePath[index - 1];
      const b = routePath[index];
      return progress === 1 ? routePath[routePath.length - 1] : {
        lat: a.lat + (b.lat - a.lat) * part,
        lng: a.lng + (b.lng - a.lng) * part,
      };
    };
    const getProgress = () => Math.min(Math.max((Date.now() - tripStartedAt) / duration, 0), 1);
    const updatePosition = () => {
      const progress = getProgress();
      setDriver(positionAt(progress));
      if (progress >= 1) announceDeliveryArrival(orderId);
      return progress;
    };
    if (updatePosition() >= 1) return undefined;
    const timer = setInterval(() => {
      if (updatePosition() >= 1) clearInterval(timer);
    }, 50);
    return () => clearInterval(timer);
  }, [routePath, showDriver, tripStartedAt, orderId]);

  if (loadError) return <p className="tracker-map-unavailable">Google Maps could not be loaded.</p>;
  if (!isLoaded) return <div className="tracker-map map-loading" role="status">Loading map…</div>;

  return (
    <GoogleMap
      mapContainerClassName="tracker-map"
      center={origin}
      zoom={13}
      options={{ scrollwheel: false, streetViewControl: false, mapTypeControl: false }}
      onLoad={setMap}
    >
      {routePath.length > 0 && <Polyline path={routePath} options={{ strokeColor: '#2e7d32', strokeOpacity: 0.85, strokeWeight: 5 }} />}
      <OverlayView position={origin} mapPaneName={OverlayView.OVERLAY_MOUSE_TARGET}>
        <div className="tracker-map-point tracker-map-point-origin" title="FreshBite Cafe · Miramar, Panaji">
          <img src={restaurantIcon} alt="FreshBite Cafe" className="tracker-map-icon" />
        </div>
      </OverlayView>
      <InfoWindow position={origin}><div><strong>FreshBite Cafe</strong><br />Miramar, Panaji, Goa</div></InfoWindow>
      <OverlayView position={target} mapPaneName={OverlayView.OVERLAY_MOUSE_TARGET}>
        <div className="tracker-map-point tracker-map-point-destination" title={address || 'Delivery address'}>
          <img src={homeIcon} alt="Delivery address" className="tracker-map-icon" />
        </div>
      </OverlayView>
      {showDriver && (
        <OverlayView position={driver} mapPaneName={OverlayView.OVERLAY_MOUSE_TARGET}>
          <div className="tracker-map-point tracker-map-point-driver" title="Delivery driver">
            <img src={deliveryBikeIcon} alt="Delivery rider" className="tracker-map-icon" />
          </div>
        </OverlayView>
      )}
      {routeError && <InfoWindow position={origin}><div>{routeError}</div></InfoWindow>}
    </GoogleMap>
  );
}

function parseCoordinates(order) {
  const raw = order?.coordinates;
  if (typeof raw === 'string') {
    const [lat, lng] = raw.split(',').map(Number);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return [lat, lng];
  }
  const lat = Number(order?.latitude);
  const lng = Number(order?.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [lat, lng] : null;
}

/**
 * Customer-facing stages are derived by the backend from kitchen and delivery state.
 */
const STEPS_TAKEOUT = [
  {
    key: 'placed',
    label: 'Order Placed',
    description: 'Your order has been received and is being queued.',
  },
  {
    key: 'preparing',
    label: 'Being Prepared',
    description: 'Our kitchen is crafting your meal right now.',
  },
  {
    key: 'ready',
    label: 'Ready for Pick up',
    description: 'Your order is ready! Come collect it from the counter.',
  },
  {
    key: 'completed',
    label: 'Paid & Completed',
    description: 'Payment has been completed and your takeout order is closed.',
  },
];

const STEPS_DINE_IN = [
  {
    key: 'placed',
    label: 'Order Placed',
    description: 'Your order has been received and is being queued.',
  },
  {
    key: 'preparing',
    label: 'Being Prepared',
    description: 'Our kitchen is crafting your meal right now.',
  },
  {
    key: 'ready',
    label: 'A Meal is Ready',
    description: 'Each dish will be served to you one at a time.',
  },
  {
    key: 'served',
    label: 'Meal Served',
    description: 'All dishes have been served to your table.',
  },
  {
    key: 'completed',
    label: 'Completed & Paid',
    description: 'Payment has been completed. Thank you for dining with us!',
  },
];

const STEPS_DELIVERY = [
  {
    key: 'placed',
    label: 'Order Placed',
    description: 'Your order has been received and is being queued.',
  },
  {
    key: 'preparing',
    label: 'Being Prepared',
    description: 'Our kitchen is crafting your meal right now.',
  },
  {
    key: 'ready',
    label: 'Ready for Pickup',
    description: 'Your order is ready for the delivery handoff.',
  },
  {
    key: 'out_for_delivery',
    label: 'Out for Delivery',
    description: 'Your order is on its way to you!',
  },
  {
    key: 'awaiting_delivery_otp',
    label: 'OTP Verification',
    description: 'A 4-digit OTP was sent to your email for the driver to verify.',
  },
  {
    key: 'delivered',
    label: 'Delivered',
    description: 'The order has been delivered and OTP verification is complete.',
  },
  {
    key: 'completed',
    label: 'Delivered & Completed',
    description: 'Payment and delivery closure are complete.',
  },
];

export default function OrderTracker() {
  const { orderId } = useParams();
  const navigate = useNavigate();
  const { user, token, handleAuthFailure } = useContext(AuthContext);

  const [statusData, setStatusData] = useState(null);
  const [sequenceOrders, setSequenceOrders] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tripStartedAt, setTripStartedAt] = useState(null);
  const [issueFormOpen, setIssueFormOpen] = useState(false);
  const [issueTag, setIssueTag] = useState('');
  const [issueMessage, setIssueMessage] = useState('');
  const [issueSending, setIssueSending] = useState(false);
  const [issueFeedback, setIssueFeedback] = useState('');
  const [issueError, setIssueError] = useState('');
  const [deliveryOtp, setDeliveryOtp] = useState('');
  const [deliveryOtpSending, setDeliveryOtpSending] = useState(false);
  const [deliveryOtpFeedback, setDeliveryOtpFeedback] = useState('');
  const [deliveryOtpError, setDeliveryOtpError] = useState('');
  const [showRatingModal, setShowRatingModal] = useState(false);
  const [deliveryRating, setDeliveryRating] = useState(0);
  const [hoverRating, setHoverRating] = useState(0);
  const [deliveryComment, setDeliveryComment] = useState('');
  const [deliveryTipPercent, setDeliveryTipPercent] = useState(null);
  const [ratingSubmitting, setRatingSubmitting] = useState(false);
  const [ratingError, setRatingError] = useState('');
  const [ratingSuccess, setRatingSuccess] = useState('');

  useEffect(() => {
    if (!user || !token) return;
    fetchStatus();
    // Refresh often enough for admin status changes to reach the tracker promptly.
    const interval = setInterval(fetchStatus, 5000);
    return () => clearInterval(interval);
  }, [orderId, token]);

  useEffect(() => {
    if (!user || !token) return undefined;
    let cancelled = false;
    setSequenceOrders(null);
    (async () => {
      try {
        const response = await fetch('/api/orders/user', {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await readJsonResponse(response);
        if (!response.ok) throw new Error(data.error || 'Failed to load order history.');
        if (!cancelled) setSequenceOrders(Array.isArray(data) ? data : []);
      } catch {
        if (!cancelled) setSequenceOrders(null);
      }
    })();
    return () => { cancelled = true; };
  }, [orderId, token, user]);

  const destination = parseCoordinates(statusData);
  const dailyOrderLabel = useMemo(() => {
    if (!Array.isArray(sequenceOrders) || !statusData?.order_id) return '—';
    const records = sequenceOrders.some((order) => order.order_id === statusData.order_id)
      ? sequenceOrders
      : [...sequenceOrders, statusData];
    const labels = daySequenceLabels(records, {
      keyOf: (order) => order.order_id,
      dayOf: (order) => order.created_at,
      sortOf: (order) => timestampFor(order.created_at),
      tieOf: (order) => order.order_id,
    });
    return labels.get(statusData.order_id) || '—';
  }, [sequenceOrders, statusData?.order_id, statusData?.created_at]);
  const isDelivery = String(statusData?.order_type || '').toLowerCase() === 'delivery';
  const isDineIn = String(statusData?.order_type || '').toLowerCase().replace(/[- ]/g, '') === 'dinein';
  const isTakeout = String(statusData?.order_type || '').toLowerCase() === 'takeout';
  const ratingDismissKey = `freshbite_delivery_rating_dismissed_${orderId}`;
  const foodSubtotal = useMemo(() => {
    const matchedOrder = Array.isArray(sequenceOrders)
      ? sequenceOrders.find((order) => order.order_id === orderId)
      : null;
    const sourceItems = matchedOrder?.items || statusData?.items || [];
    return sourceItems.reduce((sum, item) => {
      if (item.is_cancelled) return sum;
      const price = Number(item.price) || 0;
      const qty = Number(item.quantity) || 1;
      return sum + price * qty;
    }, 0);
  }, [sequenceOrders, orderId, statusData?.items]);
  useEffect(() => {
    if (!isDelivery || statusData?.delivery_status !== 'delivered' || statusData?.has_delivery_feedback !== false) {
      return;
    }
    try {
      if (localStorage.getItem(ratingDismissKey)) return;
    } catch { /* ignore storage errors */ }
    setShowRatingModal(true);
  }, [isDelivery, statusData?.delivery_status, statusData?.has_delivery_feedback, ratingDismissKey]);
  useEffect(() => {
    if (!isDelivery || !['out_for_delivery', 'awaiting_delivery_otp'].includes(statusData?.stage)) {
      setTripStartedAt(null);
      return;
    }
    const trip = readDeliveryTrip(orderId) || ensureDeliveryTripStarted(orderId);
    setTripStartedAt(trip.startedAt);
  }, [isDelivery, orderId, statusData?.stage]);

  const fetchStatus = async () => {
    try {
      const res = await fetch(`/api/orders/status/${orderId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await readJsonResponse(res);
        setError(data.error || 'Failed to fetch order status.');
        setLoading(false);
        return;
      }
      const data = await readJsonResponse(res);
      setStatusData(data);
      setError('');
    } catch (err) {
      setError('Could not reach the server. Please check your connection.');
    } finally {
      setLoading(false);
    }
  };

  const submitOrderIssue = async (event) => {
    event.preventDefault();
    setIssueSending(true);
    setIssueFeedback('');
    setIssueError('');
    try {
      const response = await fetch('/api/contact/order-issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ order_id: statusData.order_id, issue_tag: issueTag, message: issueMessage }),
      });
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not send your issue report.');
      setIssueFeedback(data.message || 'Your issue report was sent.');
      setIssueTag('');
      setIssueMessage('');
      setIssueFormOpen(false);
    } catch (submitError) {
      setIssueError(submitError.message);
    } finally {
      setIssueSending(false);
    }
  };

  const handleDismissRatingModal = () => {
    try {
      localStorage.setItem(ratingDismissKey, '1');
    } catch { /* ignore storage errors */ }
    setShowRatingModal(false);
    setRatingError('');
  };

  const handleSubmitDeliveryRating = async (event) => {
    event.preventDefault();
    if (deliveryRating < 1 || deliveryRating > 5) {
      setRatingError('Please select a rating from 1 to 5 stars.');
      return;
    }
    setRatingSubmitting(true);
    setRatingError('');
    try {
      const payload = {
        rating: deliveryRating,
        comment: deliveryComment.trim() || undefined,
      };
      if (!statusData?.has_checkout_tip) {
        payload.tip_percent = deliveryTipPercent ?? 0;
      }
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/delivery-feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      if (handleAuthFailure && handleAuthFailure(response)) return;
      const data = await readJsonResponse(response);
      if (response.status === 409) {
        setStatusData((prev) => (prev ? { ...prev, has_delivery_feedback: true } : prev));
        setRatingSuccess(data.error || 'Feedback has already been submitted for this delivery.');
        setShowRatingModal(false);
        return;
      }
      if (!response.ok) {
        throw new Error(data.error || 'Could not submit delivery feedback.');
      }
      setStatusData((prev) => (prev ? { ...prev, has_delivery_feedback: true } : prev));
      setRatingSuccess('Thank you for rating your delivery!');
      setShowRatingModal(false);
    } catch (submitError) {
      setRatingError(submitError.message || 'Could not submit delivery feedback.');
    } finally {
      setRatingSubmitting(false);
    }
  };

  const submitDeliveryOtp = async (event) => {
    event.preventDefault();
    setDeliveryOtpSending(true);
    setDeliveryOtpFeedback('');
    setDeliveryOtpError('');
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/verify-delivery-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ otp: deliveryOtp }),
      });
      const data = await readJsonResponse(response);
      if (!response.ok) throw new Error(data.error || 'Could not verify the delivery code.');
      setDeliveryOtp('');
      setDeliveryOtpFeedback(data.message || 'Delivery confirmed. Thank you!');
      await fetchStatus();
    } catch (verifyError) {
      setDeliveryOtpError(verifyError.message);
    } finally {
      setDeliveryOtpSending(false);
    }
  };

  if (!user) {
    return (
      <div className="tracker-page">
        <div className="tracker-container">
          <div className="profile-auth-gate">
            <h2>Please log in</h2>
            <p>You need to be signed in to track your order.</p>
            <Link to="/menu" className="tracker-back-btn">Go to Menu</Link>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="tracker-page">
        <div className="tracker-container">
          <div className="tracker-card tracker-loading">
            <p>Fetching order status…</p>
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="tracker-page">
        <div className="tracker-container">
          <div className="tracker-card tracker-error">
            <p>{error}</p>
              <button className="tracker-back-btn" onClick={() => navigate('/profile')}>
              Back to Profile
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isDeliveryFailed = isDelivery && statusData.stage === 'delivery_failed';
  const orderIssueAllowed = canReportOrderIssue(statusData.created_at);
  const steps = isDineIn ? STEPS_DINE_IN : isDelivery
    ? STEPS_DELIVERY.map((step) => step.key === 'completed' && isDeliveryFailed
      ? { ...step, key: 'delivery_failed', label: 'Delivery Failed', icon: 'X', description: 'Our team has been notified that delivery could not be completed.' }
      : step)
    : STEPS_TAKEOUT;

  // Determine which step index is currently active
  const effectiveDineInStage = isDineIn
    ? (statusData.stage === 'ready' && statusData.items?.length && statusData.items.every((item) => item.item_status === 'served')
      ? 'served'
      : (statusData.stage === 'meal_ready' ? 'ready' : statusData.stage))
    : statusData.stage;
  const activeIndex = steps.findIndex((step) => step.key === (isDineIn ? effectiveDineInStage : statusData.stage));

  // Format the placed date nicely
  const placedDate = new Date(statusData.created_at).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  return (
    <div className="tracker-page">
      <div className="tracker-container tracker-layout">
        <Link
          to="/profile"
          className="tracker-back-btn tracker-back-icon-btn"
          aria-label="Back to Profile"
          title="Back to Profile"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M19 12H5" />
            <path d="m12 19-7-7 7-7" />
          </svg>
        </Link>
        <div className="tracker-card">
          <h2>Live Order Tracker</h2>
          <p className="tracker-order-meta">
            Order <code>{dailyOrderLabel}</code> · {statusData.order_type} · Placed{' '}
            {placedDate}
          </p>

          {!isDelivery ? (
            <section className="tracker-local-status" aria-live="polite">
              <div>
                <h3>{isDineIn ? (effectiveDineInStage === 'completed' ? 'Completed & Paid' : effectiveDineInStage === 'served' ? 'Meal Served' : effectiveDineInStage === 'ready' ? 'A Meal is Ready' : 'Table service status') : isTakeout && statusData.stage === 'completed' ? 'Paid & Completed' : 'Cafe pickup status'}</h3>
                <p>{isDineIn ? (effectiveDineInStage === 'completed' ? 'Payment has been completed. Thank you for dining with us!' : effectiveDineInStage === 'served' ? 'All dishes have been served. Request the bill when you are ready.' : effectiveDineInStage === 'ready' ? 'Each dish will be served to you one at a time.' : 'Follow your order progress here; our team will bring it to your table.') : isTakeout && statusData.stage === 'completed' ? 'Payment has been completed and your takeout order is closed.' : statusData.stage === 'ready' ? 'Your order is ready! Collect it from the counter.' : 'Your order is being prepared at the cafe. Collect it from the counter when it is ready.'}</p>
              </div>
            </section>
          ) : (
            <section className="tracker-map-section" aria-label="Delivery route">
              <h3>Delivery route</h3>
              {destination ? (
                <DeliveryMap
                  destination={destination}
                  address={statusData.address}
                  showDriver={['out_for_delivery', 'awaiting_delivery_otp'].includes(statusData.stage)}
                  tripStartedAt={tripStartedAt}
                  orderId={orderId}
                />
              ) : <p className="tracker-map-unavailable">Delivery location is not available for this order.</p>}
              {statusData.stage === 'out_for_delivery' && <p className="tracker-driver-caption">{destination ? 'Your driver is on the way.' : 'Your order is out for delivery.'}</p>}
              {statusData.stage === 'delivery_failed' && <p role="status">Delivery could not be completed{statusData.delivery_failure_reason ? `: ${statusData.delivery_failure_reason}` : '.'}</p>}
              {statusData.delivery_status === 'awaiting_otp' && (
                <p className="tracker-driver-caption" role="status">
                  A 4-digit OTP was sent to your email. Share it with the driver to verify delivery.
                </p>
              )}
            </section>
          )}

          {/* -- Stepper -- */}
          <div className="tracker-stepper">
            {steps.map((step, idx) => {
              const isCompleted = statusData.stage === 'completed' && step.key === 'completed';
              const isDone = idx < activeIndex || isCompleted;
              const isActive = !isDeliveryFailed && !isCompleted && idx === activeIndex;
              const isFailed = isDeliveryFailed && step.key === 'delivery_failed';
              const isLast = idx === steps.length - 1;

              return (
                <Fragment key={step.key}>
                <div className="tracker-step">
                  <div className="step-icon-col">
                    <div
                      className={`step-circle ${isDone ? 'done' : ''} ${isActive ? 'active' : ''} ${isFailed ? 'failed' : ''}`}
                      aria-label={isDone ? 'Completed step' : isActive ? 'Current step' : 'Upcoming step'}
                    >
                      {isFailed ? 'X' : isDone ? '✓' : ''}
                    </div>
                    {!isLast && (
                      <div className={`step-line ${isDone && !(isDeliveryFailed && step.key === 'out_for_delivery') ? 'done' : ''}`} />
                    )}
                  </div>
                  <div className="step-content">
                    <div
                      className={`step-label ${isDone ? 'done' : ''} ${isActive ? 'active' : ''} ${isFailed ? 'failed' : ''}`}
                    >
                      {step.label}
                    </div>
                    <div
                      className={`step-description ${isActive ? 'active' : ''}`}
                    >
                      {step.description}
                    </div>
                  </div>
                </div>
                </Fragment>
              );
            })}
          </div>

          {/* -- Items summary -- */}
          {statusData.items && statusData.items.length > 0 && (
            <div className="tracker-items-summary">
              <h3>Items in this order</h3>
              <ul className="tracker-items-ul">
                {statusData.items.map((item) => (
                  <li key={item.id}>
                  <span className="tracker-item-status">{item.completed ? 'Complete' : 'In progress'} </span>
                    {item.title}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {orderIssueAllowed && <section className="tracker-issue-section" aria-label="Report an order issue">
            <div><h3>Need help with this order?</h3><p>Send our team an issue report and we’ll follow up.</p></div>
            {!issueFormOpen && <button type="button" className="tracker-issue-button" onClick={() => { setIssueError(''); setIssueFormOpen(true); }}>Report Order Issues</button>}
            {issueFeedback && <p className="tracker-issue-success" role="status">{issueFeedback}</p>}
            {issueError && <p className="tracker-issue-error" role="alert">{issueError}</p>}
            {issueFormOpen && <form className="tracker-issue-form" onSubmit={submitOrderIssue}>
              <label htmlFor="order-issue-tag">What went wrong?</label>
              <select id="order-issue-tag" value={issueTag} onChange={(event) => setIssueTag(event.target.value)} required>
                <option value="">Select an issue</option>
                {ORDER_ISSUE_TAGS.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
              </select>
              <label htmlFor="order-issue-message">Additional details (optional)</label>
              <textarea id="order-issue-message" rows="3" maxLength="2000" value={issueMessage} onChange={(event) => setIssueMessage(event.target.value)} placeholder="Tell us a little more about the issue." />
              <div className="tracker-issue-actions"><button type="submit" className="tracker-issue-button" disabled={issueSending || !issueTag}>{issueSending ? 'Sending…' : 'Send report'}</button><button type="button" className="tracker-issue-cancel" onClick={() => setIssueFormOpen(false)}>Cancel</button></div>
            </form>}
          </section>}

          {ratingSuccess && (
            <p className="delivery-rating-confirmation" role="status">{ratingSuccess}</p>
          )}
        </div>
      </div>

      {showRatingModal && (
        <div className="delivery-rating-backdrop" role="dialog" aria-modal="true" aria-labelledby="delivery-rating-title">
          <div className="delivery-rating-modal">
            <button
              type="button"
              className="delivery-rating-close"
              aria-label="Close rating dialog"
              onClick={handleDismissRatingModal}
            >
              ×
            </button>
            <h3 id="delivery-rating-title">Rate Your Delivery</h3>
            <p className="delivery-rating-subtitle">How was your delivery experience for this order?</p>

            <form onSubmit={handleSubmitDeliveryRating} className="delivery-rating-form">
              <div
                className="delivery-rating-stars"
                role="group"
                aria-label="Star rating"
                onMouseLeave={() => setHoverRating(0)}
              >
                {[1, 2, 3, 4, 5].map((star) => {
                  const isFilled = star <= (hoverRating || deliveryRating);
                  return (
                    <button
                      key={star}
                      type="button"
                      className={`delivery-rating-star${isFilled ? ' active' : ''}`}
                      aria-label={`${star} star${star === 1 ? '' : 's'}`}
                      aria-pressed={star === deliveryRating}
                      onMouseEnter={() => setHoverRating(star)}
                      onFocus={() => setHoverRating(star)}
                      onBlur={() => setHoverRating(0)}
                      onClick={() => {
                        setDeliveryRating(star);
                        setRatingError('');
                      }}
                    >
                      <svg
                        className="delivery-rating-star-svg"
                        viewBox="0 0 24 24"
                        width="32"
                        height="32"
                        aria-hidden="true"
                      >
                        <path
                          d="M12 2.75l2.84 5.76 6.36.92-4.6 4.49 1.09 6.33L12 17.26l-5.69 2.99 1.09-6.33-4.6-4.49 6.36-.92L12 2.75z"
                          fill={isFilled ? 'currentColor' : 'none'}
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  );
                })}
              </div>

              <label htmlFor="delivery-rating-comment" className="delivery-rating-label">
                Comment (optional)
              </label>
              <textarea
                id="delivery-rating-comment"
                rows="3"
                maxLength="500"
                className="delivery-rating-textarea"
                placeholder="Share a quick note about your delivery..."
                value={deliveryComment}
                onChange={(e) => setDeliveryComment(e.target.value)}
              />

              {statusData?.has_checkout_tip ? (
                <p className="delivery-rating-tip-note">
                  A tip is already included with this order.
                </p>
              ) : (
                <div className="delivery-rating-tip-section">
                  <span className="delivery-rating-label">Add a tip for your driver (optional)</span>
                  <div className="delivery-rating-tip-options">
                    {[10, 15, 20].map((pct) => {
                      const preview = foodSubtotal > 0 ? ((foodSubtotal * pct) / 100).toFixed(2) : null;
                      const selected = deliveryTipPercent === pct;
                      return (
                        <button
                          key={pct}
                          type="button"
                          className={`delivery-rating-tip-btn${selected ? ' selected' : ''}`}
                          onClick={() => setDeliveryTipPercent(selected ? 0 : pct)}
                        >
                          <span>{pct}%</span>
                          {preview !== null && <small>₹{preview}</small>}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      className={`delivery-rating-tip-btn${!deliveryTipPercent ? ' selected' : ''}`}
                      onClick={() => setDeliveryTipPercent(0)}
                    >
                      <span>₹0</span>
                      <small>No tip</small>
                    </button>
                  </div>
                </div>
              )}

              {ratingError && (
                <p className="delivery-rating-error" role="alert">{ratingError}</p>
              )}

              <div className="delivery-rating-actions">
                <button
                  type="button"
                  className="delivery-rating-skip"
                  onClick={handleDismissRatingModal}
                  disabled={ratingSubmitting}
                >
                  Skip
                </button>
                <button
                  type="submit"
                  className="delivery-rating-submit"
                  disabled={ratingSubmitting || deliveryRating < 1}
                >
                  {ratingSubmitting ? 'Submitting…' : 'Submit'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
