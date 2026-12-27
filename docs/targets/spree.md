# Checking a local Spree 6 store

How to run idempotency-check against [Spree Commerce](https://spreecommerce.org) 6.1.1 on your own machine. Everything here stays local: the store listens on `127.0.0.1` only, payments use Spree's offline **Check** method, and no live shop is ever involved.

The config is in [`examples/spree/`](../../examples/spree/). It checks four Store API calls, each as a signed-in customer:

| Operation | Call | Counted (counter / database cross-check) |
|---|---|---|
| createCart | `POST /api/v3/store/carts` | the customer's open carts |
| addItem | `POST /carts/{cartId}/items` | the cart's item quantity |
| addPayment | `POST /carts/{cartId}/payments` | the cart's payments that are not invalidated |
| completeCart | `POST /carts/{cartId}/complete` | orders placed from the cart |

Each case first signs up a fresh customer, with a random `@example.test` email and a password made at run time that is never stored or printed. It then builds the cart as far as the call needs. C7's two users are two separate customers.

Signed-in customers are used because Spree documents that a guest's `POST /carts` ignores the key ("a retry may leave behind a second, empty cart"). Checked locally on 27 Dec 2026: a signed-in customer's repeated `POST /carts` with the same key returns the first cart, with `Idempotent-Replayed: true`.

## 1. Create the store

Requires Docker and Node 22 or later.

```sh
npx create-spree-app@2.6.0 my-spree --no-storefront --no-seller-dashboard --no-dashboard \
  --no-agent-skills --no-docs-mcp --no-start --use-npm
cd my-spree
```

Pin the image instead of `latest` (on 21 Dec 2026, `latest` was labelled `nightly`): set `SPREE_VERSION_TAG=6.1.1` in `.env`.

## 2. Local-only settings

Create `docker-compose.override.yml` next to `docker-compose.yml`:

```yaml
# Local test store only.
services:
  web:
    environment:
      # One fresh customer per case: raise the per-IP limits on sign-up and login
      # (defaults 3 and 5 a minute), on requests per key (300 a minute) and on
      # requests per server key (600 a minute, which also applies to sign-up).
      SPREE_RATE_LIMIT_REGISTER: "1000"
      SPREE_RATE_LIMIT_LOGIN: "1000"
      SPREE_RATE_LIMIT_PER_KEY: "100000"
      SPREE_RATE_LIMIT_PER_SERVER_KEY: "100000"
```

Start Spree on loopback only. The default publishes port 3000 to your whole network.

```sh
SPREE_PORT=127.0.0.1:3100 docker compose up -d
```

## 3. Admin user, sample data, payment method

```sh
docker compose exec -e EMAIL=admin@example.test -e PASSWORD='<a password>' web bin/rails spree:cli:create_admin
docker compose exec web bin/rails spree:load_sample_data
# Make the offline Check method available to shoppers (by default it is admin-only):
docker compose exec web bin/rails runner \
  'Spree::PaymentMethod.find_by!(type: "Spree::PaymentMethod::Check", name: "Check").update!(display_on: "both")'
docker compose exec web bin/rails spree:cli:ensure_api_key   # prints the publishable key (pk_...)
```

## 4. Run

From this repository:

```sh
SPREE_PUBLISHABLE_KEY=pk_... SPREE_DIR=/path/to/my-spree \
  npm run check -- check --config examples/spree/idempotency.config.ts
```

- `SPREE_URL` defaults to `http://127.0.0.1:3100`.
- `SPREE_DIR` turns on the database cross-check, which runs `psql` in the stack's `postgres` container. Without it, only Spree's API is counted.
- `SPREE_VARIANT_ID` picks the product variant; by default the first purchasable sample variant is used.

## What to expect

- C2 is Not testable for createCart and completeCart: their request body is empty, so there is no field to change.
- C8 (key expiry) is not run: Spree keeps keys for 24 hours.
- If the API count and the database count ever disagree, the report says so at the start of the reason (decision 010).
