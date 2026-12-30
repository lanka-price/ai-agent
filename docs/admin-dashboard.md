# Admin dashboard

The API serves a vanilla page at `/admin` and JSON under `/admin/api/*`.

JSON routes require `ADMIN_TOKEN` (at least 24 characters) in `X-Admin-Token` or `Authorization: Bearer`. The compare is constant-time. Requests are limited to 30 per minute per IP. Every mutating action is written to `admin_actions`.

The HTML page itself holds no secrets. Nginx must still keep `/admin` off the public internet, or put an extra allow-list in front of it. Do not proxy `/admin` without that restriction.

```nginx
location /admin {
  allow 127.0.0.1;
  # add the operator IP, then:
  deny all;
  proxy_pass http://127.0.0.1:3100;
}
```

`ADMIN_ALLOW_SYSTEMD=true` lets the dashboard start timers and restart or stop `lankaprice-agent`. Leave it unset on a laptop. Source "run now" always starts a detached ingestion CLI and logs the PID.

Apply `docs/sql/74_admin_dashboard.sql` before enabling the page. Push and STT are not part of this dashboard yet.
