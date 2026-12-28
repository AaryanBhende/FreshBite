export const recordTableStatusChange = async (
  queryable,
  {
    tableId,
    diningSessionId = null,
    previousStatus = null,
    newStatus,
    changedByUserId = null,
    reason = null,
  }
) => {
  if (!tableId || !newStatus || previousStatus === newStatus) return;
  await queryable.query(
    `INSERT INTO table_status_history
     (table_id, dining_session_id, previous_status, new_status, changed_by_user_id, reason)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [tableId, diningSessionId, previousStatus, newStatus, changedByUserId, reason]
  );
};

export const recordOrderActivity = async (
  queryable,
  {
    orderId = null,
    diningSessionId = null,
    tableId = null,
    actorUserId = null,
    actorRole = null,
    eventType,
    metadata = null,
  }
) => {
  if (!eventType) return;
  await queryable.query(
    `INSERT INTO order_activity
     (order_id, dining_session_id, table_id, actor_user_id, actor_role, event_type, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      orderId,
      diningSessionId,
      tableId,
      actorUserId,
      actorRole,
      eventType,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );
};
