# Turning on card payments for Nap Credits

Card recharge (features/nap-credits.clan) is built and switched off. With no
Stripe keys, Recharge says "Card payments are not set up yet" and admins add
credits by hand on People › Credits. These steps turn it on. None of them
changes code.

Do UAT first with Stripe's **test** keys, and only then production with the
**live** keys.

## 1. The Stripe account (the owner, once)

1. Create Napkin's Stripe account and complete the business details: the
   company, its bank account for payouts, and its VAT number.
2. Prices: the app charges each pack's price plus VAT (23% by default) as one
   total. Stripe Tax is not used. To change the rate, or to make pack prices
   include VAT, use People › Credits › Recharge packs.
3. Receipts: in Settings › Customer emails, turn on "Successful payments" so
   Stripe emails each buyer a receipt.

## 2. Keys and the webhook (per environment)

In the Stripe dashboard, in test mode for UAT and live mode for production:

1. **Secret key.** Developers › API keys. Use the secret key (`sk_test_…` or
   `sk_live_…`), or a restricted key (`rk_…`) with write access to Checkout
   Sessions.
2. **Webhook.** Developers › Webhooks › Add endpoint:
   - URL: `https://<the studio's address>/api/stripe/webhook`, for example
     `https://uat.studio.napkin.ie/api/stripe/webhook`.
   - Events: `checkout.session.completed` and
     `checkout.session.async_payment_succeeded`.
   - After saving it, reveal its **signing secret** (`whsec_…`).

## 3. Store them in AWS (a person)

```sh
aws sso login --profile napkin
export AWS_PROFILE=napkin AWS_REGION=eu-west-1
aws secretsmanager create-secret --name napkin-uat/web/stripe-secret-key --secret-string 'sk_test_…'
aws secretsmanager create-secret --name napkin-uat/web/stripe-webhook-secret --secret-string 'whsec_…'
```

Note the two ARNs the commands print. Use `napkin-staging/…` or the production
stack's names for the other environments.

## 4. Give them to the web server (Terraform, a person applies)

In `infra/envs/uat/terraform.tfvars` (or staging's), set:

```hcl
stripe_secret_key_arn     = "arn:aws:secretsmanager:eu-west-1:<account>:secret:napkin-uat/web/stripe-secret-key-…"
stripe_webhook_secret_arn = "arn:aws:secretsmanager:eu-west-1:<account>:secret:napkin-uat/web/stripe-webhook-secret-…"
```

Then plan, read and apply:

```sh
cd infra/envs/uat
terraform plan -out=stripe.tfplan
```

The plan may change only:

- the web task definition, with two new secrets
  (`NAPKIN_STRIPE_SECRET_KEY`, `NAPKIN_STRIPE_WEBHOOK_SECRET`) and, when
  invites are off, `NAPKIN_STUDIO_URL`;
- the task execution role's policy, which may now read the two secrets.

A person runs `terraform apply stripe.tfplan`. Then deploy, so the running
service picks up the new task definition (CLAUDE.md, "Infrastructure changes").

## 5. Check it

1. On People › Credits, "Card payments" says **on**.
2. As a person with credits, open the credits button, then Recharge. Pick the
   pilot pack: Pay €121.77 by card opens Stripe.
3. Pay with Stripe's test card `4242 4242 4242 4242`, any future date and any
   CVC. Back in the studio, the panel says "Payment received", and within a
   minute the balance rises by 750.
4. In Stripe › Webhooks › the endpoint, resend the event. The balance does not
   change: a session is credited once.
5. People › Credits › that person: the card addition shows with the Stripe
   session.

## Turning it off

Set both variables back to `""`, then plan, apply and deploy. Recharge says
card payments are not set up, and credits already bought stay.

## Refunds

Refund in the Stripe dashboard, then remove the credits on People › Credits ›
Add credits with a minus number and a note.
