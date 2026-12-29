---
name: manage-webhooks
description: Register ZapSign webhooks for a set of events, move them to another address and retire the old ones without losing notices. Use it when a system has to hear about signatures or its address changes.
---

# Manage webhooks

A webhook is one event sent to one address. ZapSign gives an `id` when it is created, and that id is the only way to delete it later. ZapSign's API does not list webhooks. `list_created_webhooks` shows the ones created with this server on this computer; any other is seen only in ZapSign's panel. Say so whenever you show the list.

## 1. Settle this first

- **The account.** `zapsign-sandbox` for tests, `zapsign-prod` for the real one. An address for tests must never be registered in production, nor the other way round.
- **The address.** HTTPS, and already answering 2xx. Deploy the receiver before you register it.
- **The events.** Only the ones the receiver handles. The user or the receiver's code says which; do not register all of them just in case.
- **How the receiver knows that it is ZapSign.** A header with a secret, in `headers[]`. The value goes to ZapSign and to the log, and the form does not show it. Prefer that the user gives it, and do not repeat it in your answers.

## 2. Register them

One `create_webhook` for each event. With several, use `repeat_write` so that the user approves them once and sees the events side by side:

```json
{
  "tool": "create_webhook",
  "calls": [
    { "body": { "url": "https://hooks.example.com/zapsign", "type": "doc_signed" } },
    { "body": { "url": "https://hooks.example.com/zapsign", "type": "doc_refused" } }
  ]
}
```

If it stops half way, the answer says which were created. Send only the others: the same event registered twice arrives twice.

Then try it: finish a test document in the sandbox and see that the notice reaches the receiver.

## 3. Move them to another address

There is no way to change the address of a webhook. Create the new ones, check that they arrive, and only then delete the old ones, so that no notice is lost:

1. `list_created_webhooks` for the old ones, and the user for the ones that are only in the panel.
2. Deploy the new receiver. While both are registered every event arrives at both, so the system behind them must bear getting it twice.
3. `repeat_write` with `create_webhook` for the new address.
4. Wait until a real event has arrived at the new one.
5. `repeat_write` with `delete_webhook` and the ids of the old ones, `{ "body": { "id": 123 } }`. It cannot be undone, so show the list before.
6. Ask the user to delete in the panel the ones this server does not know.

If a notice was lost in between, `recover-missed-webhooks` says how to get it back.

## When notices fail

This has been observed: ZapSign sends an email when at least half of a day's deliveries fail, and disables the webhook when more than 90 % do. A disabled one stays in `list_created_webhooks`, which does not know of it: look in the panel. Fix the receiver first and then enable it there, or create it again.
