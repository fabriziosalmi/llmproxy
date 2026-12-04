"""
GDPR compliance routes — Data Subject Rights.

Endpoints:
  POST /api/v1/gdpr/erase/{subject}   — Right to erasure (Article 17)
  GET  /api/v1/gdpr/export/{subject}  — Data Subject Access Request (Article 15)
  GET  /api/v1/gdpr/retention          — View retention policy
  POST /api/v1/gdpr/purge              — Manual trigger: purge expired records
"""

import hashlib
import json
import logging
import time

from fastapi import APIRouter, HTTPException, Request

from core.auth_policy import auth_enabled
from proxy.routes.deps import GdprAgent
from store.audit_chain import RESERVED_SUBJECTS

logger = logging.getLogger("llmproxy.routes.gdpr")


def create_router(agent: GdprAgent) -> APIRouter:
    router = APIRouter()

    def _check_admin_auth(request: Request):
        """Enforce API key auth on GDPR mutating endpoints.

        Unauthenticated access to erase/export allows any caller to delete or
        exfiltrate all subject data without a trace.  Auth is skipped only when
        explicitly disabled (development mode).
        """
        if not auth_enabled(agent.config):
            return
        from proxy.auth_helpers import parse_bearer, principal_already_verified

        # The middleware ran and admitted this caller — possibly on a JWT,
        # which this closure's key check would refuse. Defer to its verdict.
        if principal_already_verified(request):
            return

        token = parse_bearer(request.headers.get("Authorization", ""))
        if not agent._verify_admin_key(token):
            raise HTTPException(status_code=401, detail="GDPR: Unauthorized")

    def _check_subject(subject: str) -> None:
        # R2-09: a minimum length, so a short string cannot stand for a subject.
        if len(subject) < 8:
            raise HTTPException(
                status_code=400, detail="Subject must be at least 8 characters"
            )
        # The audit chain's own rows (removal records, the erasure and export
        # trail) are filed under these names. They are nobody's personal data,
        # and erasing them would delete the record of every earlier erasure.
        if subject in RESERVED_SUBJECTS:
            raise HTTPException(
                status_code=400, detail="Subject is reserved for the audit trail itself"
            )

    @router.post("/api/v1/gdpr/erase/{subject}")
    async def erase_subject(subject: str, request: Request):
        """Right to erasure (GDPR Article 17).

        Audit-before-delete ordering: GDPR Article 17 + Article 30 require
        a record of every erasure request to exist independently of whether
        the deletion succeeded. The previous order (delete → audit) meant
        a log_audit failure after a successful delete left no trail —
        compliance break. Now we log the intent first; if audit fails the
        delete never runs (fail-closed). If the audit succeeds but the
        subsequent delete fails, the audit row already records the request
        and the operator can investigate from the trail.
        """
        _check_admin_auth(request)
        _check_subject(subject)

        # 1. Pre-audit: write the intent into the hash chain BEFORE any
        #    irreversible action. The subject goes in as its SHA-256: the row
        #    outlives the erasure, and a record of an erasure that still spells
        #    out who was erased has kept the one thing it was asked to remove.
        #    Whoever needs to show that a given subject was erased hashes the
        #    identifier they hold and looks for it.
        subject_digest = hashlib.sha256(subject.encode("utf-8")).hexdigest()
        audit_meta = json.dumps(
            {
                "action": "erase",
                "subject_sha256": subject_digest,
                "phase": "intent",
            },
            separators=(",", ":"),
        )
        try:
            await agent.store.log_audit(
                ts=int(time.time()),
                req_id=f"gdpr-erase-{subject_digest[:16]}",
                session_id="GDPR_SYSTEM",
                key_prefix="GDPR",
                model="",
                provider="",
                status=202,  # Accepted — about to attempt
                prompt_tokens=0,
                completion_tokens=0,
                # slopless-disable-next-line VBC-007 -- zero placeholder; float USD estimates drift 4e-8 over 10M sums
                cost_usd=0.0,
                latency_ms=0.0,
                blocked=False,
                block_reason="",
                metadata=audit_meta,
            )
        except Exception as audit_err:
            # Fail-closed: no audit trail → no destructive action. The
            # operator must fix audit logging before erasures can resume.
            logger.error(
                f"GDPR erasure REFUSED for subject='{subject}': pre-audit failed: {audit_err}"
            )
            raise HTTPException(
                status_code=503,
                detail="Audit log unavailable; erasure refused (fail-closed)",
            ) from audit_err

        # 2. Execute the deletion.
        try:
            result = await agent.store.delete_subject_data(subject)
        except Exception as delete_err:
            # Audit row is already in the chain marking the intent. Log
            # the failure server-side and surface 500 to the caller.
            logger.error(
                f"GDPR erasure FAILED for subject='{subject}' (audit recorded): {delete_err}"
            )
            raise HTTPException(
                status_code=500,
                detail="Erasure failed after audit; check server logs",
            ) from delete_err
        total_deleted = sum(result.values())

        if total_deleted == 0:
            # Audit row is already there — leave it. The caller learns
            # nothing existed, the trail still shows the request was made.
            raise HTTPException(
                status_code=404, detail=f"No data found for subject '{subject}'"
            )

        logger.info(f"GDPR erasure: subject='{subject}' deleted={result}")
        return {
            "status": "erased",
            "subject": subject,
            **result,
        }

    @router.get("/api/v1/gdpr/export/{subject}")
    async def export_subject(subject: str, request: Request):
        """Data Subject Access Request (GDPR Article 15).

        Returns all data associated with the subject, scrubbed of
        sensitive fields (API keys, tokens). Response is JSON.
        """
        _check_admin_auth(request)
        _check_subject(subject)
        data = await agent.store.export_subject_data(subject)
        total_records = (
            len(data.get("audit", []))
            + len(data.get("spend", []))
            + len(data.get("roles", []))
        )

        if total_records == 0:
            raise HTTPException(
                status_code=404, detail=f"No data found for subject '{subject}'"
            )

        # Scrub sensitive fields from export
        from core.export import scrub_dict

        scrubbed_audit = [scrub_dict(r) for r in data.get("audit", [])]
        scrubbed_spend = [scrub_dict(r) for r in data.get("spend", [])]

        # GDPR Article 15: log who accessed which subject's data + when, in
        # the same hash-chained audit log so the access trail is tamper-
        # evident. Erase already does this; export was missing the trail.
        await agent.store.log_audit(
            ts=int(time.time()),
            req_id=f"gdpr-export-{subject[:16]}",
            session_id="GDPR_SYSTEM",
            key_prefix="GDPR",
            model="",
            provider="",
            status=200,
            prompt_tokens=0,
            completion_tokens=0,
            # slopless-disable-next-line VBC-007 -- zero placeholder; float USD estimates drift 4e-8 over 10M sums
            cost_usd=0.0,
            latency_ms=0.0,
            blocked=False,
            block_reason="",
            metadata=json.dumps(
                {"action": "export", "subject": subject, "records": total_records},
                separators=(",", ":"),
            ),
        )

        return {
            "subject": subject,
            "exported_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "record_count": total_records,
            "audit_log": scrubbed_audit,
            "spend_log": scrubbed_spend,
            "identity": data.get("roles", []),
        }

    @router.get("/api/v1/gdpr/retention")
    async def retention_policy():
        """View the configured data retention policy."""
        gdpr_cfg = agent.config.get("gdpr", {})
        return {
            "retention_days": gdpr_cfg.get("retention_days", 90),
            "auto_purge": gdpr_cfg.get("auto_purge", True),
            "purposes": [
                "security_monitoring",
                "cost_tracking",
                "audit_compliance",
            ],
            "legal_basis": "Article 6(1)(f) — Legitimate Interest (Security)",
            "data_categories": [
                "session_id",
                "api_key_prefix",
                "model_usage",
                "cost_data",
            ],
        }

    @router.post("/api/v1/gdpr/purge")
    async def manual_purge(request: Request):
        """Manual trigger: purge records older than retention period."""
        _check_admin_auth(request)
        gdpr_cfg = agent.config.get("gdpr", {})
        retention_days = gdpr_cfg.get("retention_days", 90)
        result = await agent.store.purge_expired(retention_days)

        logger.info(f"GDPR purge: retention={retention_days}d deleted={result}")
        return {
            "status": "purged",
            "retention_days": retention_days,
            **result,
        }

    return router
