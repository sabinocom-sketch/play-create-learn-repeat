# Phase C content-protection boundary

## Repository audit

- The public site contains product descriptions and visual previews only.
- `public/` contains only the favicon; there are no paid PDFs, archives, applications, or lessons.
- No Ondas or Sudoku deployment URL is configured in this repository.
- All product editions remain `publishable = false` by default and payments remain disabled.

## Authorization implemented here

The platform validates the Better Auth session and an exact active SKU licence in PostgreSQL before a protected product route can render. A client-side flag, URL parameter, product code, or user-supplied user ID never grants access.

The protected placeholders intentionally contain no paid material. They prove the authorization boundary without falsely claiming that an external product is protected.

## Ondas gateway implemented locally

A link or redirect to a publicly reachable static deployment is not an authorization control. The selected server-enforced model is now implemented locally, but is not deployed:

1. `POST /api/ondas/launch` validates Better Auth and the exact active `ONDAS-BASE` licence.
2. It creates a random, single-use 256-bit code valid for at most 60 seconds; PostgreSQL stores only its SHA-256 hash.
3. The Ondas Node gateway exchanges that code over an authenticated server-to-server endpoint and creates a 15-minute HttpOnly session.
4. The gateway revalidates the entitlement at most every five minutes and the browser sends an online heartbeat every minute.

The current Static Site remains public and must not be removed until the new Web Service has passed staging and migration tests. The new gateway must use the same high-entropy `ONDAS_GATEWAY_SHARED_SECRET` as the platform; `ONDAS_SESSION_SECRET` is independent and belongs only to Ondas.

The first protected release is online-only. Its transition worker deletes only old `ondas-*` application caches, preserves `ondas-instrumentos-*`, localStorage and IndexedDB, and then unregisters itself. Existing standalone copies cannot be revoked.

## Sudoku and PDFs

- A downloadable Sudoku/PDF asset must not be committed under `public/`.
- Store paid files in private object storage or outside the public web root.
- Serve them through an authenticated endpoint that validates the exact SKU, or issue a short-lived signed object-storage URL only after that validation.
- The English and Portuguese lesson SKUs remain independent.

## Licence mutation boundary

This phase introduces no licence-granting endpoint. Future grants must originate from a trusted payment/admin workflow, run in a database transaction, and rely on the existing unique constraints for `(user_id, sku_id)` and `order_item_id` to remain idempotent under concurrent delivery.
