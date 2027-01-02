# 설계 목록

| 날짜 | 설계와 승인 | 실행 |
| --- | --- | --- |
| 2027-01-03 | [Expo 앱의 빌드 대상 탐지](2027-01-03-expo-discovery/design.md) — 사용자 “지정해라.”, L1 개발 환경과 운영 배포 | [#635](https://github.com/seorilabs/seorilabs-backoffice/issues/635) |
| 2027-01-03 | [보고서 저장 메모리](2027-01-03-report-save-memory/design.md) — #632에서 생긴 정정 작업과 웹의 메모리 초과 수정, L1 개발 환경과 운영 배포 | [#633](https://github.com/seorilabs/seorilabs-backoffice/issues/633) |
| 2027-01-02 | [Google Play 설치 수와 AdMob 광고 지표 수집 v1](2027-01-02-play-installs-and-admob/design.md) — 사용자 “Google play 설치수 Admob 연결은 진행하자”, 실제 파일 형식 수정과 누락 알림, L1 서비스 검증과 운영 배포 | [#631](https://github.com/seorilabs/seorilabs-backoffice/issues/631) |
| 2027-01-01 | [GCP 월 예산 경고 기준 낮추기 v1](2027-01-01-gcp-budget-threshold/design.md) — 사용자 “1번 진행해”, 20,000원에서 10,000원으로, L1 서비스 검증과 운영 배포 | [#629](https://github.com/seorilabs/seorilabs-backoffice/issues/629) |
| 2026-12-29 | [사용하지 않는 마켓과 설정 자동 갱신 v1](2026-12-29-disabled-market-rebase/design.md) — 사용자 “넣어”, 꺼 둔 마켓을 빌드 대상 비교에서 제외, L1 서비스 검증과 운영 배포 | [#627](https://github.com/seorilabs/seorilabs-backoffice/issues/627) |
| 2026-12-25 | [스토어 공식 공지 수집 종료 v1](2026-12-25-retire-official-feeds/design.md) — 사용자 “없애고 배포도 하자.”, 기존 설정 버전은 계속 읽음, L3 전체 회귀와 운영 배포 | [#625](https://github.com/seorilabs/seorilabs-backoffice/issues/625) |
| 2026-12-25 | [결과를 내지 않는 예약 작업 제거 v1](2026-12-25-retire-idle-jobs/design.md) — 사용자 “쓸모없는 잡이 있는지도 살펴보고 한번에 처리하고 배포하자”, 예약 작업 5개 제거, L3 전체 회귀와 운영 배포 | [#623](https://github.com/seorilabs/seorilabs-backoffice/issues/623) |
| 2026-12-24 | [앱인토스 콘솔 지표 수집 종료 v1](2026-12-24-retire-ait-console-metrics/design.md) — 사용자 “앱인토스 수집 안해도 되니까 끄자”, 수집과 보고 제거·과거 자료 보존, L1 서비스 검증과 운영 배포 | [#615](https://github.com/seorilabs/seorilabs-backoffice/issues/615) |
| 2026-12-24 | [아침 9시 수익 보고와 인프라 비용 보고 v1](2026-12-24-daily-revenue-report/design.md) — 사용자 “진행하자”와 구성 선택, Google Play 판매 집계 추가, L1 서비스 검증과 운영 배포 | [#613](https://github.com/seorilabs/seorilabs-backoffice/issues/613) |
| 2026-12-21 | [앱 목록 갱신 배치 시간 초과 복구](2026-12-21-registry-seed-runtime/design.md) — 사용자 승인, 설계 버전 `8a1f5fb`, L1 서비스 검증과 운영 배포 및 복구 알림 확인 | [#611](https://github.com/seorilabs/seorilabs-backoffice/issues/611) |
| 2026-12-21 | [GA4 스트림별 내보내기 누락 판정](2026-12-21-ga4-stream-export-dates/design.md) — 사용자 “구현·검증 후 운영 배포까지 승인”, 설계 버전 `23e9ef7` | [#609](https://github.com/seorilabs/seorilabs-backoffice/issues/609) |
| 2026-12-16 | [새 앱의 지표 연결 누락 점검](2026-12-16-new-app-metric-connections/design.md) — 사용자 “진행해라.”, L1 개발 환경과 운영 배포 | [#606](https://github.com/seorilabs/seorilabs-backoffice/issues/606) |
| 2026-12-16 | [밤 정정 작업 분리, GA4 수집 장애 조건, KDP 예약 재시도](2026-12-16-report-correction-and-ga4-alert/design.md) — 사용자 “따로조사한 문제들도 고치자”, L1 개발 환경과 운영 배포·수집기 교체 | [#604](https://github.com/seorilabs/seorilabs-backoffice/issues/604) |
| 2026-12-16 | [순위보고 복구, KDP의 NAS 보관 제거, 실패 재알림](2026-12-16-rank-report-memory-and-kdp/design.md) — 사용자 “1. 진행해라. 2. NAS 보관은 필요없다. 진행해라”, L1 개발 환경과 운영 배포·수집기 교체 | [#602](https://github.com/seorilabs/seorilabs-backoffice/issues/602) |
| 2026-11-18 | [광고 보상과 결제 푸시의 첫 줄 보정](2026-11-18-slack-operational-preview/design.md) — 사용자 “메시지를 다시 보정하자”, 이어 “배포도 해”, L1 서비스 개발 환경과 운영 배포 | [#593](https://github.com/seorilabs/seorilabs-backoffice/issues/593) |
| 2026-11-17 | [주간 지표 점검 발송 재개와 밀린 분석 실행 정리](2026-11-17-weekly-insight-worker/design.md) — 사용자 선택 (a) “워커가 주간 신호도 처리, 쌓인 오래된 실행은 취소”, L1 개발 환경과 운영 배포 | [#590](https://github.com/seorilabs/seorilabs-backoffice/issues/590) |
| 2026-11-17 | [앱인토스 콘솔 수집의 활동 0과 실패 구분](2026-11-17-ait-console-empty-days/design.md) — 사용자 “실패원인 확인하고 고치자”, 행 부재를 활동 0과 집계 대기로 구분, L1 개발 환경과 운영 배포·과거 칸 재조회 | [#589](https://github.com/seorilabs/seorilabs-backoffice/issues/589) |
| 2026-11-17 | [Next.js 16.4.6 보안 패치](2026-11-17-next-16-4-6/design.md) — 사용자 “남은것 처리해”, GHSA-mfr8-8qww-v76h, L3 개발 환경(CI 전체 회귀)과 운영 배포 | [#586](https://github.com/seorilabs/seorilabs-backoffice/issues/586) |
| 2026-11-17 | [배포 전 필수 시크릿 키 확인](2026-11-17-deploy-secret-preflight/design.md) — 사용자 “추천안으로 진행하자”, 11/15 Slack 중단 재발 방지, L1 서비스 검증과 운영 배포 | [#584](https://github.com/seorilabs/seorilabs-backoffice/issues/584) |
| 2026-10-29 | [Slack 운영 기능 전체 이전 v2](2026-10-29-slack-notifications/design.md) — 사용자 승인, 13개 알림 목적지와 기존 21개 운영 기능 전환, L3 개발 환경 검증과 공개 서비스 반영 | [실행 티켓](2026-10-29-slack-notifications/execution-ticket.md), [설정 확인](2026-10-29-slack-notifications/setup.md) |
| 2026-10-28 | [검색 순위 수집 확대와 Google Play 관측 v1](2026-10-28-keyword-frequency-and-play/design.md) — 사람 검토 대기, 하루 3회 보고와 검색어 확대, L1 서비스 검증과 운영 반영 제안 | 구현 전 |
| 2026-10-24 | [배치모니터링 채널과 실행 결과 카드 v1](2026-10-24-batch-monitoring/design.md) — 사용자 “승인한다.”, 승인 커밋 `083904c`, L1 서비스 검증과 운영 반영 | [#530](https://github.com/seorilabs/seorilabs-backoffice/issues/530) |
| 2026-10-22 | [예약 작업 실패 대응](2026-10-22-cron-failures/design.md) — 사용자 수정 지시 승인, L1 서비스 검증과 운영 반영 | [#522](https://github.com/seorilabs/seorilabs-backoffice/issues/522) |
| 2026-10-19 | [건별 알림과 리뷰 일간 통계](2026-10-19-direct-notifications/design.md) — 사용자 직접 지시, 운영 UID와 11시 통계 선택, L1 서비스 검증과 운영 반영 | [#520](https://github.com/seorilabs/seorilabs-backoffice/issues/520) |
| 2026-10-19 | [앱 운영 이벤트 건별 알림 복원](2026-10-19-app-event-rows/design.md) — 사용자 건별 복원 선택, L1 서비스 검증과 웹 운영 반영 | [#518](https://github.com/seorilabs/seorilabs-backoffice/issues/518) |
| 2026-10-18 | [Play 승격 제어 ref](2026-10-18-play-promotion-control-ref/design.md) — 사용자 “둘다 진행”, L1/dev | [#489](https://github.com/seorilabs/seorilabs-backoffice/issues/489) |
| 2026-10-18 | [앱인토스 결측 지표 부분 저장](2026-10-18-ait-partial-metrics/design.md) — 사용자 직접 수정 지시, L3 개발 환경 검증·PR·병합 범위 | [#485](https://github.com/seorilabs/seorilabs-backoffice/issues/485) |
| 2026-10-17 | [Claude API 전환 v1](2026-10-17-claude-api/design.md) — 연결 변경 직접 수행 지시, L1 개발 검증·Ready PR 범위 | BO-CLAUDE-20261017-v1 · [#468](https://github.com/seorilabs/seorilabs-backoffice/issues/468) |
| 2026-10-08 | [운영·지표·외부 피드백 통합 v1](2026-10-08-operations-insights/design.md) — 최종 계획에 대한 구현 지시 | BO-OPS-20261008-v1 |
| 2026-10-11 | [Discord 운영·검색 순위 카드 문구 v1](2026-10-11-ops-alert-card-copy/design.md) — 시안 방향·[범위·멘션 v2](2026-10-11-ops-alert-card-copy/scope-and-notifications.md)·[일일 순위표 v3](2026-10-11-ops-alert-card-copy/daily-rank-report.md) 승인 | BO-ALERT-COPY-20261011-v3 |
| 2026-10-12 | [검색 순위 웹 조회·시각화 v1](2026-10-12-keyword-rank-web/design.md) — 승인·구현 진행 | BO-KEYWORD-WEB-20261012-v1 |
| 2026-10-12 | [IAP 관리 경로와 앱 카드 정리 v1](2026-10-12-iap-app-card-cleanup/design.md) — 사용자 “진행” 승인 (`ed118bc`) | BO-IAP-CARDS-20261012-v1 · [#457](https://github.com/seorilabs/seorilabs-backoffice/issues/457) |
