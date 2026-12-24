# Security Specification (Phase 0 — Payload-First Security TDD)

Target Database: `cekorderidhlookup` (Project: `virtual-ellipse-138923`)

## Data Invariants
1. **Default Deny**: All unlisted collections and legacy `app_users` credentials are unconditionally denied.
2. **No Unauthenticated or Anonymous Access**: Anonymous sign-ins and unauthenticated callers have zero read or write access to any business, membership, or metadata collection.
3. **One-Time Verified Owner Enrollment**: Only `tghsupriyadi@gmail.com` with `email_verified == true` and `sign_in_provider == 'google.com'` may create `system_meta/enrollment` and their own initial `super_admin` membership — and ONLY when `system_meta/enrollment` does not yet exist. Once created, `system_meta/enrollment` is permanently immutable.
4. **No Self-Privilege Escalation**: Non-super-admin users can NEVER create or delete memberships, and may ONLY update `lastLoginAt` on their own active `memberships/{uid}` doc.
5. **Menu-Scoped & Role-Scoped Dataset Access**:
   - Viewers have read-only access to datasets in their `allowedMenus`.
   - Operators may stage/publish datasets and update follow-ups within their `allowedMenus`, but CANNOT clear datasets, edit master data, or manage users.
   - Admins/Super Admins may clear datasets (strictly incrementing `clearEpoch` and `revision`) and manage master data.
   - Only Super Admins may manage `memberships`, `username_reservations`, and view `audit_logs`.
6. **Terminal State Locking**: Once a `dataset_manifests/{uploadId}` or chunk transitions from `staging` to `committed` or `aborted`, further mutations are rejected.
7. **Append-Only Audit Logs**: Active members can append `audit_logs/{logId}` with `actorUid == request.auth.uid`, but updates and deletes are strictly forbidden.

## The "Dirty Dozen" Adversarial Payloads (All Must Return `PERMISSION_DENIED`)
1. **Unauthenticated read of `/memberships/uid_1` or `/dataset_pointers/orders`**: `{ auth: null }`
2. **Anonymous user reading `/master_pcp/pcp_1`**: `{ auth: { uid: "anon", firebase: { sign_in_provider: "anonymous" } } }`
3. **Email spoofing owner enrollment (`email_verified: false`)**: `{ auth: { uid: "spoof", token: { email: "tghsupriyadi@gmail.com", email_verified: false, firebase: { sign_in_provider: "google.com" } } }, path: "system_meta/enrollment" }`
4. **Non-Google owner enrollment (`sign_in_provider: "password"`)**: `{ auth: { uid: "spoof2", token: { email: "tghsupriyadi@gmail.com", email_verified: true, firebase: { sign_in_provider: "password" } } }, path: "system_meta/enrollment" }`
5. **Replay owner enrollment after `system_meta/enrollment` exists**: `create /memberships/{uid}` with `role: "super_admin"` when lock doc already exists.
6. **Self-privilege escalation on own membership**: Operator updates `/memberships/uid_op` with `{ role: "super_admin", allowedMenus: ["users"] }`.
7. **Shadow field injection on membership update**: Super Admin updates `/memberships/uid_op` with `{ isGodMode: true }` (rejected by strict `hasOnly`).
8. **Viewer staging upload**: Viewer attempts `create /dataset_manifests/upload_1` (`status: "staging"`).
9. **Operator clearing dataset**: Operator attempts `update /dataset_pointers/closing` with `clearEpoch: existing.clearEpoch + 1, activeUploadId: null`.
10. **Terminal state mutation on committed manifest**: Operator attempts `update /dataset_manifests/upload_committed` changing `status` back to `staging` or modifying `checksum`.
11. **Path ID poisoning (> 128 chars or slashes)**: `create /follow_up_orders/<150-char-id>` or `../escape`.
12. **Audit log tampering / deletion**: Active member or admin attempts `update` or `delete` on `/audit_logs/log_1`, or `create` with spoofed `actorUid != request.auth.uid`.
