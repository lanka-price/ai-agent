# Lanka Price production system audit

**Verdict: LANKA_PRICE_PRODUCTION_AUDIT_COMPLETE_WITH_BLOCKERS**

Read-only production inspection on 15 December 2026. [End-to-end evidence](lanka-price-end-to-end-test-report.md) | [Local repairs](lanka-price-repair-log.md)

## Runtime and deployment

| Component | Status | Evidence |
| --- | --- | --- |
| Oracle VM | LIVE_VM_VERIFIED | SSH as `ubuntu` to `140.245.241.28` authenticated with the supplied key and an existing trusted host key. Ubuntu 20.04.6 LTS on x64, 2 CPUs, 952 MiB RAM, 2 GiB swap, 45 GiB root disk with 35 GiB available. Host uptime was 44 days. |
| Agent | LIVE_VM_VERIFIED | `lankaprice-agent.service` active, PID 1626949, Node 22.23.4, `/usr/bin/node dist/api/server.js`. Process directory `/home/ubuntu/Price2New/PriceIntelligence/LankaPrice`. Restart policy `on-failure`, zero automatic restarts reported, activation 15 December 2026 at 13:05 Sri Lanka time. Local environment file permissions were 0600 on the VM. |
| Proxy | LIVE_VM_VERIFIED | nginx 1.18.0 accepts public HTTP on port 80. The agent listens on loopback port 3100. Proxy buffering was disabled on `/api/ai/`. No TLS listener appeared in the VM socket inventory. |
| Monitoring | LIVE_VM_VERIFIED | Datadog agent, trace, process and system-probe services and Prometheus node exporter were running. Exporter and rpcbind listened on non-loopback addresses. Cloud ingress reachability for those listeners was outside this check. |
| Network and clock | LIVE_VM_VERIFIED | Oracle primary interface and default gateway present, NTP synchronized. VM DNS resolved DOA, HARTI, CBSL and DeepSeek. Live transport quality varied by request. |
| Build identity | BLOCKED_EXTERNAL | Deployment contains compiled files and has no Git checkout or revision manifest. Local agent HEAD was `9da1c37`. The running deployment entry point on disk had SHA-256 `2f874001bcc9865a9c7f0c000086784731c55e892517251aed6d481a393887c4`. A production commit SHA cannot be derived from that file hash. |

No evidence of a second Lanka Price service appeared in the running systemd list. No separate admin deployment, public web client, or forecast worker was verified on this VM. The checkout's public web directory is still a placeholder.

## Production failures and exposure

- Public `/ready` and `/api/inngest` returned HTTP 502 through nginx. They were routed to loopback port 3000, which had no listening process. The agent on 3100 returned 404 for readiness and 200 to the Inngest registration GET. Public `/metrics` returned 401 at the proxy and the agent returns 404 directly. The observed Inngest defect is proxy routing. Scheduled cron ingestion runs independently and was active.
- The public mobile API flow passed over HTTP. Its current transport leaves submitted questions and any auth headers carried on that endpoint unencrypted on the network.
- `/health` returned 200 and reported all dependency statuses `ok`, yet several live Ask calls failed. The LLM field reports credential presence. It provides no evidence of per-request provider availability. During a sampled window the journal recorded provider connection errors on request understanding and tool-model calls. The exact provider transport cause remains open.
- Media-heavy crawler runs and AI share a small 2-CPU instance. The snapshot showed about 306 MiB available RAM and 263 MiB swap in use. A causal link between host resource pressure and the provider errors was not established.

No production configuration changes, service restarts, pushes, or deployments were made. Proxy corrections and a TLS rollout require a production change window.
