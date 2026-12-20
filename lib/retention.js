import { query } from './db.js';

// Webhook delivery rows are operational/audit data, not user tasks. Keep
// rejected requests for a short window and valid deliveries for one quarter.
export async function applyRetentionPolicies() {
  const invalid = await query(
    `DELETE FROM webhook_events
      WHERE signature_valid = false
        AND received_at < now() - interval '7 days'`
  );

  const valid = await query(
    `DELETE FROM webhook_events
      WHERE signature_valid = true
        AND received_at < now() - interval '90 days'`
  );

  return {
    invalidWebhookEventsDeleted: invalid.rowCount || 0,
    webhookEventsDeleted: valid.rowCount || 0
  };
}
