"""Shared aggregate accounting for the existing agent ingest RPCs."""

def validate_ingest_receipt(result, expected: int) -> dict:
    """Require the complete aggregate receipt before acknowledging local rows.

    The deployed ingest contract returns received/inserted/skipped integers.
    Skipped includes server deduplication and server-side filtering. This validates accounting, not the
    existence of each individual snapshot or an independent commit proof.
    """
    if not isinstance(result, dict):
        raise RuntimeError("Event upload receipt unavailable; keeping queue for retry")
    counts = [result.get(key) for key in ("received", "inserted", "skipped")]
    if (any(type(value) is not int or value < 0 for value in counts)
            or counts[0] != expected or counts[1] + counts[2] != expected):
        raise RuntimeError("Event upload receipt incomplete; keeping queue for retry")
    if "snapshots" in result:
        shots = result["snapshots"]
        if type(shots) is not int or not 0 <= shots <= counts[1]:
            raise RuntimeError("Event snapshot receipt invalid; keeping queue for retry")
    return result
