import React, { useContext } from 'react';
import { AuthContext } from '../context/AuthContext';
import AdminReservations from '../components/AdminReservations';
import '../assets/style/operator.css';

export default function OperatorReservations() {
  const { token, handleAuthFailure } = useContext(AuthContext);

  return (
    <main className="operator-page">
      <header className="operator-heading">
        <div>
          <p>FreshBite Front of House</p>
          <h1>Reservations</h1>
          <span>Manage bookings, walk-ins, and table takeovers across today&rsquo;s shifts.</span>
        </div>
      </header>
      <AdminReservations
        token={token}
        handleAuthFailure={handleAuthFailure}
        endpointBase="/api/reservations/operator"
      />
    </main>
  );
}
