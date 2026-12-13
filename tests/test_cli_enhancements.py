from pathlib import Path

from btl.service import run_audit_files, run_batch


def test_btl_batch_and_audit_files(tmp_path: Path) -> None:
    batch = run_batch(
        {
            "operations": [
                {
                    "op": "check-translation",
                    "payload": {
                        "source_text": "9.5 million people",
                        "translation_text": "950만 명",
                    },
                },
                {"op": "analyze-claims", "payload": {"text": "Revenue rose 42% to $12M in 2025."}},
                {
                    "op": "diff-editions",
                    "payload": {"before_text": "GDP rose 3.2%.", "after_text": "GDP rose 2.8%."},
                },
            ]
        }
    )
    assert batch["operation_count"] == 3
    assert batch["error_count"] == 0
    assert all(r["status"] == "ok" for r in batch["results"])

    src = tmp_path / "en.txt"
    tr = tmp_path / "vi.txt"
    src.write_text("Output reached 4.2 million units in 2025.\n", encoding="utf-8")
    tr.write_text("Sản lượng đạt 42 triệu đơn vị năm 2025.\n", encoding="utf-8")
    audited = run_audit_files({"source_file": str(src), "translation_file": str(tr)})
    assert audited["verdict"] == "drift"
