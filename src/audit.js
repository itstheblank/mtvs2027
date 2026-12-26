export function audit(client, userId, action, target, detail = {}) {
    return client.query(
        'INSERT INTO audit_log (user_id, action, target, detail) VALUES ($1, $2, $3, $4)',
        [userId, action, target, detail]
    );
}