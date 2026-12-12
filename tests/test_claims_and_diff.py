"""Tests for claim grounding, query-anchor checks, and edition diffing."""

from __future__ import annotations

import pytest

from btl.claims import analyze_claims
from btl.fact_guard import extract_quantitative_changes
from btl.provenance import canonicalize_url, diff_editions
from btl.service import run_analyze_claims
from btl.types import ClaimInput, EditionDiffCategory, Language, SearchQueryInput


def test_analyze_claims_validates_grounding_and_query_anchors() -> None:
    text = (
        "The ministry announced on April 27, 2026 that 12 provinces joined the program.\n\n"
        "Officials did not publish the final budget."
    )
    good_claim = ClaimInput(
        id="c-good",
        source_quote=(
            "The ministry announced on April 27, 2026 that 12 provinces joined the program."
        ),
        standalone_claim="12 provinces joined the program on April 27, 2026.",
        segment_ids=["p1s1"],
        numbers=["12"],
        dates=["April 27, 2026"],
    )
    bad_claim = ClaimInput(
        id="c-bad",
        source_quote="Officials did not publish the final budget.",
        standalone_claim="Officials published 500 billion in final budget.",
        segment_ids=["p2s1"],
    )
    queries = [
        SearchQueryInput(
            language="en",
            exact_query="ministry 12 provinces April 27 2026",
            context_query="ministry program",
        ),
        SearchQueryInput(
            language="vi",
            exact_query="bộ 12 tỉnh 2026",  # misses month 4 and day 27
            context_query="chương trình mới",
        ),
    ]
    res = analyze_claims(text, language="en", claims=[good_claim, bad_claim], queries=queries)
    assert res.segment_count == 2
    assert res.claim_checks[0].grounded is True
    assert res.claim_checks[1].grounded is False
    assert len(res.claim_checks[1].reasons) >= 2
    assert res.query_checks[0].passed is True
    assert res.query_checks[1].passed is False
    assert "27" in res.query_checks[1].missing_anchors


@pytest.mark.parametrize(
    ("language", "source", "reversed_claim", "paraphrase"),
    [
        (
            "en",
            "Median request latency fell from 120 ms to 80 ms.",
            "Median request latency rose from 80 ms to 120 ms.",
            "Median request latency decreased from 120 ms to 80 ms.",
        ),
        (
            "vi",
            "Độ trễ trung vị của yêu cầu giảm từ 120 ms xuống 80 ms.",
            "Độ trễ trung vị của yêu cầu tăng từ 80 ms lên 120 ms.",
            "Độ trễ trung vị của yêu cầu đã giảm từ 120 ms xuống 80 ms.",
        ),
        (
            "ko",
            "요청 지연 시간의 중앙값은 120ms에서 80ms로 감소했다.",
            "요청 지연 시간의 중앙값은 80ms에서 120ms로 증가했다.",
            "요청 지연 시간의 중앙값은 120ms에서 80ms로 줄어들었다.",
        ),
    ],
)
def test_reversed_quantitative_change_is_not_grounded(
    language: str, source: str, reversed_claim: str, paraphrase: str
) -> None:
    def check(standalone: str):
        claim = ClaimInput(id="c1", source_quote=source, standalone_claim=standalone)
        return analyze_claims(source, language=language, claims=[claim]).claim_checks[0]  # type: ignore[arg-type]

    reversed_check = check(reversed_claim)
    assert reversed_check.grounded is False
    assert any("quantitative change conflicts" in reason for reason in reversed_check.reasons)
    # Correct paraphrases (synonym direction, same before/after/units) stay grounded.
    assert check(paraphrase).grounded is True
    assert check(source).grounded is True


def test_swapped_values_and_unit_conflict_are_not_grounded() -> None:
    source = "Median request latency fell from 120 ms to 80 ms."

    def check(standalone: str):
        claim = ClaimInput(id="c1", source_quote=source, standalone_claim=standalone)
        return analyze_claims(source, language="en", claims=[claim]).claim_checks[0]

    # Same direction word, values swapped.
    assert check("Median request latency fell from 80 ms to 120 ms.").grounded is False
    # Same values and direction, different unit.
    assert check("Median request latency fell from 120 s to 80 s.").grounded is False
    # Partial paraphrase without a before/after pair is not flagged by this rule.
    assert check("Median request latency fell to 80 ms.").grounded is True
    # Service callable (repo entrypoint) agrees on the reversed EN case.
    result = run_analyze_claims(
        {
            "text": source,
            "language": "en",
            "claims": [
                {
                    "id": "c1",
                    "source_quote": source,
                    "standalone_claim": "Median request latency rose from 80 ms to 120 ms.",
                }
            ],
        }
    )
    assert result["claim_checks"][0]["grounded"] is False


@pytest.mark.parametrize(
    ("language", "source", "reordered"),
    [
        (
            "en",
            "The program operates in 12 provinces and 80 hospitals.",
            "The program operates in 80 hospitals and 12 provinces.",
        ),
        (
            "vi",
            "Chương trình hoạt động tại 12 tỉnh và 80 bệnh viện.",
            "Chương trình hoạt động tại 80 bệnh viện và 12 tỉnh.",
        ),
        (
            "ko",
            "프로그램은 12개 주와 80개 병원에서 운영된다.",
            "프로그램은 80개 병원에서 운영되며 12개 주에서도 운영된다.",
        ),
    ],
)
def test_reordered_unrelated_list_stays_grounded(
    language: str, source: str, reordered: str
) -> None:
    claim = ClaimInput(id="c1", source_quote=source, standalone_claim=reordered)
    res = analyze_claims(source, language=language, claims=[claim])  # type: ignore[arg-type]
    assert res.claim_checks[0].grounded is True


def _grounded(source: str, standalone: str, language: str = "en"):
    claim = ClaimInput(id="c1", source_quote=source, standalone_claim=standalone)
    return analyze_claims(source, language=language, claims=[claim]).claim_checks[0]  # type: ignore[arg-type]


def test_decimal_change_and_risk_word_are_not_misread() -> None:
    # Decimal points must not split the sentence (1.2 to 0.8).
    source = "Median request latency fell from 1.2 seconds to 0.8 seconds."
    reversed_claim = "Median request latency rose from 0.8 seconds to 1.2 seconds."
    decreased = "Median request latency decreased from 1.2 seconds to 0.8 seconds."
    assert _grounded(source, reversed_claim).grounded is False
    assert _grounded(source, decreased).grounded is True
    # 'risk' is not the direction verb 'rise'.
    source = "The risk-linked latency fell from 120 ms to 80 ms."
    reversed_claim = "The risk-linked latency rose from 80 ms to 120 ms."
    decreased = "The risk-linked latency decreased from 120 ms to 80 ms."
    assert _grounded(source, reversed_claim).grounded is False
    assert _grounded(source, decreased).grounded is True


def test_preposition_after_unitless_value_is_not_a_unit() -> None:
    source = "Median request latency fell from 120 ms to 80 ms."
    in_total = "Median request latency fell from 120 to 80 in total."
    during_review = "Median request latency fell from 120 to 80 during the review."
    assert _grounded(source, in_total).grounded is True
    assert _grounded(source, during_review).grounded is True


def test_two_pairs_in_one_sentence_compare_by_local_direction() -> None:
    # Panel case: reversing the first clause of a two-pair sentence conflicts,
    # even though the second pair (and its direction) is unchanged.
    source = "Latency fell from 120 ms to 80 ms and errors fell from 10 to 5."
    changes = extract_quantitative_changes(source, Language.ENGLISH)
    assert [(c.before, c.after, c.direction) for c in changes] == [
        ("120", "80", "decrease"),
        ("10", "5", "decrease"),
    ]
    check = _grounded(source, "Latency rose from 80 ms to 120 ms and errors fell from 10 to 5.")
    assert check.grounded is False
    assert any("quantitative change conflicts" in reason for reason in check.reasons)
    # Reversing only the second clause conflicts too.
    second = _grounded(source, "Latency fell from 120 ms to 80 ms and errors rose from 5 to 10.")
    assert second.grounded is False


@pytest.mark.parametrize(
    ("language", "source", "reordered", "reversed_first", "first_pair_only"),
    [
        (
            "en",
            "Latency fell from 120 ms to 80 ms and errors rose from 5 to 10.",
            "Errors rose from 5 to 10 and latency decreased from 120 ms to 80 ms.",
            "Latency rose from 80 ms to 120 ms and errors rose from 5 to 10.",
            "Latency fell from 120 ms to 80 ms.",
        ),
        (
            "vi",
            "Độ trễ giảm từ 120 ms xuống 80 ms và lỗi tăng từ 5 lên 10.",
            "Lỗi tăng từ 5 lên 10 và độ trễ đã giảm từ 120 ms xuống 80 ms.",
            "Độ trễ tăng từ 80 ms lên 120 ms và lỗi tăng từ 5 lên 10.",
            "Độ trễ giảm từ 120 ms xuống 80 ms.",
        ),
        (
            "ko",
            "요청 지연 시간의 중앙값은 120ms에서 80ms로 감소했고 오류는 5개에서 10개로 증가했다.",
            "오류는 5개에서 10개로 증가했고 요청 지연 시간의 중앙값은 120ms에서 80ms로 감소했다.",
            "요청 지연 시간의 중앙값은 80ms에서 120ms로 증가했고 오류는 5개에서 10개로 증가했다.",
            "요청 지연 시간의 중앙값은 120ms에서 80ms로 감소했다.",
        ),
    ],
)
def test_multi_pair_reorder_is_equivalent_but_reversal_conflicts(
    language: str,
    source: str,
    reordered: str,
    reversed_first: str,
    first_pair_only: str,
) -> None:
    # Equivalent pairs matched as a multiset: clause order does not matter.
    assert _grounded(source, reordered, language).grounded is True
    # A partial standalone stating only one correct source pair is not flagged.
    assert _grounded(source, first_pair_only, language).grounded is True
    assert _grounded(source, reversed_first, language).grounded is False


@pytest.mark.parametrize(
    ("language", "source", "swapped", "paraphrase", "reordered", "partial", "partial_swapped"),
    [
        (
            "en",
            "Revenue rose from 10% to 20% and costs fell from 8% to 4%.",
            "Costs rose from 10% to 20% and revenue fell from 8% to 4%.",
            "Revenue increased from 10% to 20% and costs decreased from 8% to 4%.",
            "Costs fell from 8% to 4% and revenue rose from 10% to 20%.",
            "Revenue rose from 10% to 20%.",
            "Costs rose from 10% to 20%.",
        ),
        (
            "vi",
            "Doanh thu tăng từ 10% lên 20% và chi phí giảm từ 8% xuống 4%.",
            "Chi phí tăng từ 10% lên 20% và doanh thu giảm từ 8% xuống 4%.",
            "Doanh thu đã tăng từ 10% lên 20% và chi phí đã giảm từ 8% xuống 4%.",
            "Chi phí giảm từ 8% xuống 4% và doanh thu tăng từ 10% lên 20%.",
            "Doanh thu tăng từ 10% lên 20%.",
            "Chi phí tăng từ 10% lên 20%.",
        ),
        (
            "ko",
            "수익은 10%에서 20%로 증가했고 비용은 8%에서 4%로 감소했다.",
            "비용은 10%에서 20%로 증가했고 수익은 8%에서 4%로 감소했다.",
            "수익은 10%에서 20%로 늘었고 비용은 8%에서 4%로 줄었다.",
            "비용은 8%에서 4%로 감소했고 수익은 10%에서 20%로 증가했다.",
            "수익은 10%에서 20%로 증가했다.",
            "비용은 10%에서 20%로 증가했다.",
        ),
    ],
)
def test_swapped_subjects_with_same_values_conflict(
    language: str,
    source: str,
    swapped: str,
    paraphrase: str,
    reordered: str,
    partial: str,
    partial_swapped: str,
) -> None:
    # Same value pairs and directions, but each pair is now owned by the
    # other subject: a subject-blind multiset comparison would pass this.
    check = _grounded(source, swapped, language)
    assert check.grounded is False
    assert any("quantitative change conflicts" in reason for reason in check.reasons)
    assert any("subject" in reason for reason in check.reasons)
    # Controls: exact, synonym paraphrase, clause reordering, and a correct
    # partial single-pair claim stay grounded.
    assert _grounded(source, source, language).grounded is True
    assert _grounded(source, paraphrase, language).grounded is True
    assert _grounded(source, reordered, language).grounded is True
    assert _grounded(source, partial, language).grounded is True
    # A single pair attributed to the wrong subject conflicts on its own.
    assert _grounded(source, partial_swapped, language).grounded is False


def test_subjectless_pair_does_not_block_grounding() -> None:
    source = "Revenue rose from 10% to 20%."
    # No subject named on the claim side: nothing to disagree with.
    assert _grounded(source, "It rose from 10% to 20%.").grounded is True


def test_diff_editions_tracks_numbers_dates_negation_modality_and_legal_state() -> None:
    before = (
        "According to reports, police are investigating a 10 billion won allegation "
        "in March 2025."
    )
    after = "The court ruled on April 10, 2026 that the firm did not owe 15 billion won."
    diff = diff_editions(before, after, before_language="en", after_language="en")
    assert diff.changed is True
    assert diff.before_sha256 != diff.after_sha256
    categories = {change.category for change in diff.changes}
    assert EditionDiffCategory.NUMBER in categories
    assert EditionDiffCategory.DATE in categories
    assert EditionDiffCategory.NEGATION in categories
    assert EditionDiffCategory.LEGAL_STATE in categories


def test_canonicalize_url_normalizes_tracking_www_and_ports() -> None:
    a = canonicalize_url("HTTPS://WWW.Example.com:443/news/?utm_source=x&id=2&fbclid=y")
    b = canonicalize_url("https://example.com/news?id=2")
    assert a == b
    assert a == "https://example.com/news?id=2"
