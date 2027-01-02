# 통합 지표 연결과 일간 보고 운영

설계·승인과 L3 테스트 계획은 [승인 설계](design/2026-10-18-unified-daily-metrics/design.md)에 있다. 자료가 없는 소스는 성과 0으로 표시하지 않는다.

## 연결

앱 통합 관리의 **지표 보고 소스**에서 계정·앱 공개 식별자·원천 시간대와 기존 credential logical ID를 입력한다. 기존 중앙 설정의 초안→검증→활성화 서비스, 앱 권한, revision 동시성 검사를 그대로 사용한다. 다른 설정을 편집해도 이 연결을 보존한다. 각 연결의 수집 사용 여부를 개별 중지할 수 있다. 비밀값은 이 화면과 DB에 저장하지 않는다.

| 소스 | 기존 자격증명 | 필요한 입력·확인 |
|---|---|---|
| App Store 분석 | `shared/apple/app-store-connect-uploader` | issuer ID, 숫자 app ID, UTC. bundle ID를 공급자에서 다시 확인한다. 최초 ONGOING·ONE_TIME_SNAPSHOT 생성에는 계정의 보고서 관리 권한이 필요하다. |
| Google Play 설치 보고 | `shared/google-play/publisher` | 개발자 계정의 보고서 bucket, package, `America/Los_Angeles`. 네 계정의 bucket은 `src/lib/analytics/providers/play-reports.ts`의 `PLAY_REPORT_BUCKETS`에 있다. Seolee Apps만 `pubsite_prod_rev_` 이름을 쓴다. 게시 권한과 보고서 bucket 읽기 권한은 별개다. |
| Google Play 판매 보고 | `shared/google-play/publisher` | 앱별 연결 없이 판매용 개발자 계정의 `pubsite_prod_<개발자 ID>/sales/` 월별 파일을 읽는다. 계정 목록은 `src/lib/finance/play-sales.ts`에 있다. 주문번호와 구매자 위치는 저장하지 않는다. |
| Android 품질 | `shared/google-play/publisher` | 기존 identity의 공개 client ID, package, America/Los_Angeles. 공식 앱 목록·품질 API 권한·DAILY 최신 종료일을 확인한다. |
| AdMob 네트워크 보고 | `shared/admob/reporting` | publisher·AdMob app ID, 별도 보고 OAuth 동의(`admob.readonly`)와 계정 시간대. 같은 설정의 ads 식별자와 공식 앱 목록을 대조한다. iOS는 bundle과 Apple 숫자 app ID의 기존 연결도 검증한다. Play/Firebase 인증으로 대체하지 않는다. |

Apple은 Standard 보고서만 사용하여 Detailed와 중복 합산하지 않는다. 다운로드·발견/참여·설치/삭제·세션·오류·동의·구매·구독 이벤트/상태를 지원한다. 모든 페이지와 segment를 확인하고 MD5·크기 검증을 마친 뒤 날짜 partition을 저장한다. 같은 날짜의 더 최신 processingDate는 이전 차원 행을 통째로 대체한다. 최초 자료 생성 대기와 개인정보 보호에 따른 빈 셀은 확인된 0이 아니다.

Play는 국가별 월간 설치 파일을 읽는다. 공식 안내는 열 이름을 `Package Name`으로 적지만 실제 파일은 `Package name`이다. 파일의 generation을 고정하고 CRC32C를 검증한다. 전체 합계 파일을 함께 합산하지 않는다. API 연결이 없는 공식 파일은 `POST /api/admin/analytics/import-play-report`로 원본 base64·SHA256·공식 gs 경로·generation·processingDate를 제공한다. 관리자 토큰과 기존 identity의 공식 파일 메타데이터 읽기 권한이 필요하며 앱/계정/패키지/월/설정/해시/generation/크기/CRC32C가 다르면 거절한다. 임의 버전 숫자는 자동 수집의 기준값을 높이지 못한다. 응답은 runId와 처리 날짜 범위다.

AdMob은 header·row·footer와 matchingRowCount·경고를 검사한다. micro 금액은 실제 통화 단위로 변환하며 응답률·표시율·eCPM은 원천 분자·분모로 계산한다. GA4 광고 수익과 더하지 않는다. 광고 소스별 mediation 보고는 네트워크 보고와 서로 다른 범위이며 네트워크 자료로 광고 소스별 수치를 만들어내지 않는다.

판매·환불·정산 파일, 광고 집행 계정, Firebase 품질·실험·메시지 내보내기는 실제 계정/자료와 필수 입력을 확인하기 전까지 연결로 표시하지 않는다. Apple 판매·정산에는 Vendor Number와 보고서 역할, Play 판매·정산에는 실제 보고 bucket·유형이 필요하다. GA4 export만으로 Crashlytics·Performance 내보내기 존재를 판단하지 않는다.

## 새 앱 연결과 누락 점검

점검은 두 곳에서 한다. 연결하면 다음 점검에서 해소된다.

- 10:00 GA4 수집 뒤: 이벤트가 들어오는데 수집하지 않는 GA4 속성과, App Store에 공개됐는데 분석 연결이 없는 앱을 “앱 지표 연결”로 알린다.
- 08:00과 10:00 확장 지표 수집 뒤: 이번 달이나 지난달 설치 보고서가 있는데 연결이 없는 앱과, 스토어와 이어진 AdMob 앱 가운데 수집하지 않는 것을 “앱 스토어·광고 보고 연결”로 알린다. 새 앱의 기본 계정인 Seorilabs Studio는 백오피스에 없는 패키지도 알린다.

GA4 속성이 없는 앱, 검색어, Android 품질 연결, 스토어와 잇지 않은 AdMob 앱은 알리지 않는다.

- **GA4:** 속성에 일별 BigQuery 내보내기를 만든다. 관리 API로 만들었으면 게임 프로젝트에서 `firebase-measurement@system.gserviceaccount.com`에 `roles/bigquery.user`와 `roles/logging.logWriter`를 준다. 수집 계정(`shared/gcp/ga4-fleet-reader`)에 `roles/bigquery.dataViewer`와 `roles/bigquery.jobUser`를 준 뒤 중앙 설정의 `ga4`에 프로젝트와 데이터셋을 넣는다. 스토어 패키지를 바꿔 앱 스트림이 늘면 내보내기의 대상 스트림에도 추가한다. 내보내기는 켠 다음 날부터 확인한다.
  새 스트림을 내보내기에 추가하면 GA4 관리 변경 이력에서 BigQuery 연결 ID와 스트림이 처음 포함된 시각을 확인한다. [공급자 관측 API](FLEET_CONTROL_PLANE.md)에 앱의 저장소 ID, `provider: google-analytics`, `resourceType: ga4-bigquery-link`, `resourceId: properties/<propertyId>/bigQueryLinks/<linkId>`를 넣고 `payload: { "schemaVersion": 1, "streams": [{ "streamId": "<숫자 ID>", "firstLinkedAt": "<ISO 8601>", "changeEventId": "<변경 이력 ID>" }] }`를 기록한다. 재연결이 있었다면 최초 연결 시각을 확인한다.
- **Google Play 설치:** 지표 보고 소스에 `play-reports` 연결을 추가한다. 계정에는 그 앱이 있는 개발자 계정의 bucket, 자료에는 패키지를 넣는다. 첫 파일은 첫 설치 뒤 며칠 지나 생긴다.
- **AdMob:** AdMob 콘솔에서 앱을 스토어와 연결한다. 중앙 설정의 `ads`에 게시자, 앱 ID, 광고 단위를 넣고 플랫폼마다 `admob` 연결을 추가한다. iOS는 App Store 분석 연결이 먼저 있어야 한다. 동의가 풀리면 카탈로그 `shared/admob/reporting`에 적힌 계정으로 다시 동의하고 로컬 원본과 SealedSecret을 함께 바꾼다.
- **App Store 분석:** App Store Connect에서 ONGOING과 ONE_TIME_SNAPSHOT 보고서 요청을 만들고, 지표 보고 소스에 연결을 추가한다.

## 수집과 발행

`backoffice-extended-metrics`는 08:00과 10:00 KST에 같은 배포 이미지의 전용 worker로 실행한다. 조회에 필요한 자격증명만 전달하며 Discord·GitHub mutation 토큰은 주입하지 않는다. 활성 연결의 제공되는 최근 90일 자료를 가져오고 원천 버전·해시로 재처리를 구분한다. Apple 다운로드 캐시는 모든 checksum과 인스턴스 전체 저장 완료 범위가 확인될 때 재사용한다. 실행 전체의 일부 실패나 설정 revision 변경은 성공한 인스턴스의 기록을 무효화하지 않는다. 수집 실행 API는 `/api/admin/analytics/extended-collect`이며 실행별 ID·범위·상태를 반환한다. 웹에 필요한 source credential이 없으면 원장을 쓰기 전에 `409 worker_required`로 전용 작업 실행을 안내한다. `failed` worker 실행만 실패 exit로 남고, 일부 인스턴스 실패는 `partial`로 보존하여 성공한 원본까지 작업 전체 재시도로 내려받지 않는다. `not_landed`는 원장에 기록한다. 연결마다 원천 시간대의 요청 범위를 반환한다.

10:45 준비와 11:00 발행은 별도 작업이다. 발행은 저장된 문서·PNG만 읽고 외부 수집·AI 응답을 기다리지 않는다. 부족한 입력은 수집 현황에 표시하며 변화가 없어도 발행한다. 늦은 자료는 버전과 근거를 함께 보존하고 구형 보고서는 자동 변환하지 않는다. 월요일에는 같은 발행본에 주간 관측 범위와 추이를 포함한다. 월간 비용은 기존 비용 수집의 실제 기준월과 상태로 표시하고 앱별 배분을 추정하지 않는다.

종합 보고서·Discord·CSV는 같은 발행 버전의 자료를 사용한다. 앱별 지표 화면은 최신 자료 탐색이며 발행 당시 고정 수치와 구분한다. 원천 기간·시간대·통화·대상·분모를 유지하고 고유 기기 수를 차원 사이에 합산하지 않는다. 국가·버전·유입·광고 형식은 최신 기준일의 원천 차원 행을 최대 200행 표시하고 전체 원천은 DB에 보존한다. 구독 상태·이벤트, 다운로드 종류는 별도 시계열로 유지하며 순서가 없는 행동 집계를 사용자 전환 퍼널로 만들지 않는다.

배포·전송 응답만으로 완료를 판정하지 않는다. exact SHA/digest·migration·웹 표시·CronJob·worker·Discord 메시지/첨부/고정 버전 링크와 숫자를 각각 다시 읽는다.

공급자 시간대에서 완료된 마지막 날까지만 요청하며 최근 AdMob 추정 수익도 잠정 구간을 변화 판정에서 제외한다. 원천이 확인된 분모 0은 해당 없음이고, 누락 셀과 구분하여 다른 행의 가중 비율을 계산한다. 월 비용은 기존 09:00 수집에서 보존한 snapshot과 수집 시각을 10:45에 고정한다. 전환일 첫 발행 전에 비용 작업을 한 번 수동 실행하고, 이미 지난 컷오프를 소급하지 않는다. 정정은 당시 재고정한 비용 수치도 반영하되 수집 시각만 바뀐 것은 정정하지 않는다. 입력 고정 뒤 공급자 비용을 다시 조회하지 않는다.

같은 날짜의 값·차원·완성 상태가 동일하면 파일 해시·수집일이 바뀌어도 중복 적재와 정정을 생략한다. Play generation의 high-water mark는 수집 원장에 보존하고 낮은 버전의 수동 가져오기를 거절한다. Apple의 동일 날짜 교체 근거는 [Data Completeness and Corrections](https://developer.apple.com/documentation/analytics-reports/data-completeness-corrections)이며 구독 2종과 실제 연속 원본 대조는 자료 도착 뒤 별도 확인한다.

전환 배포가 11시 이후이면 `POST /api/admin/metric-highlights?day=YYYY-MM-DD`로 전일의 미발행 여부를 확인하고 한 번 발행한다. 이미 발행된 보고서의 원래 시각을 덮지 않는다. 연결을 저장한 뒤 이전 이미지로 복구할 때에는 추가 필드를 읽는 이 버전 이상을 사용하거나 중앙 설정 서비스에서 이전 설정을 새 버전으로 활성화한 뒤 이미지 복구를 진행한다. 기존 ACTIVE revision의 payload를 직접 수정하지 않는다.

## 개선 이슈 등록

등록은 기존 operator-command worker의 유지보수와 실행 대기열·임대·감사 원장을 사용한다. 별도 폴링 루프와 분석 worker의 GitHub 쓰기 권한을 추가하지 않는다. 최신 중앙 계약·JSON schema·등록 문서를 exact SHA로 읽고 ENABLED 저장소만 02시·14시 중앙 슬롯에 한 번 순회한다. 실행 예산은 해당 occurrence 입력에 고정한다. 열린 자동 처리 이슈·최근 종료 이슈·관련 PR·기본 브랜치·최근 수정 및 배포·표본을 먼저 확인한다. 금액 변화 단독으로 등록하지 않는다.

코드의 명시적 선언과 실제 경로를 확인한 유한 후보 목록만 고정하고, 매 생성 전에 정책·재고·기본 브랜치·분모·관찰 기간·근거·필수 라벨을 다시 확인한다. POST 권한은 후보당 한 번만 감사 원장에 기록한다. 앱 자동 운영 중지와 실행 마감을 생성 직전에도 다시 검사한다. 현재 검증된 코드 경로와 선언 계약으로 문제 키를 만들며 제목·모델 slug·줄 번호·들여쓰기 변화로 새 문제를 만들지 않는다. 같은 파일의 다른 이벤트·실행 경로는 별개다. 열린 문제와 사람이 기각한 같은 문제를 연결하고, 수정 완료 뒤 현재 코드에서 다시 재현되는 결함은 수정 후 관찰 기간과 표본부터 재검증한다. 같은 실행에서 결과를 낸 문제를 다시 시도하지 않는다. 후보 판단과 POST 시도·미확정·확정 결과는 서로 다른 기록 키를 사용하며, 해당 시도의 확정 결과만 guard를 해제한다. GitHub 클라이언트의 자동 재전송을 끄며 응답 불명은 먼저 이슈 마커·본문·라벨을 읽는다. 확인되지 않으면 전역 guard를 유지해 새 등록을 중지한다. 생성 POST 자체의 명확한 4xx 거절은 미생성으로 기록하고 해당 실행을 종료한다. 생성 뒤 GET 오류는 거절로 간주하지 않는다. 이미 확인한 이슈는 후속 편집·보관 때문에 재확인하지 않고, 미확인 이슈만 보관된 저장소에서도 조회한다. 응답 불명 상태를 관리자 강제 해제로 우회하거나 SQL로 풀지 않는다. 만료 실행 복구는 readback만 수행한다. 새 이슈 0건은 정상이며 코드 변경·PR·릴리스는 하지 않는다.

전체 기능의 긴급 중지는 `backoffice-runtime-flags` ConfigMap의 `FEATURE_METRIC_ISSUE_REGISTRATION=false`이며 해당 worker rollout으로 반영한다. 누락 시에도 중지 상태이며 배포가 운영 중지 값을 덮지 않는다. 중앙 운영 중지는 `/api/control-plane/metric-issue-registration` GET의 `updatedAt`을 읽고 POST에 `enabled`, `expectedUpdatedAt`, `maxElapsedMs`(최대 600000), `maxTokens`(최대 40000)를 넣는다. 기존 control-plane 관리자 principal·토큰·Idempotency-Key가 필요하다. 상태·설정 버전·감사는 같은 transaction이며 재전송은 동일 결과를 반환한다. 활성화는 수집 활성화와 별개다. 초기 정의가 없으면 실행하지 않는다.

공개 저장소에는 운영 숫자나 모델의 자유 서술을 넣지 않고 현재 공개 코드의 검증한 발췌와 고정 안내만 기재한다. 라이브 인과·피해 규모가 미확정이므로 등록 중요도는 P3로 제한한다. 공개 코드·CI만으로 인수조건을 확인하는 이슈는 cloud, 비공개 근거를 재조회해야 하는 이슈는 local로 구분한다. 비공개 측정 기간·기준선·표본·수집 범위는 실행 원장에 보존한다. 보고서에는 같은 snapshot 시점의 등록·기존 이슈 연결·근거 부족·관찰·정책 제외·입력 필요 결과가 포함된다. 앱별 입력·관찰·제외 상태는 최신 실행 안의 여러 사유를 보존하며, 해소된 이전 실행의 입력 과제가 남지 않는다. 등록·연결 이력은 별도로 유지한다. 정오 이후 결과는 기존 보고서의 새 버전으로 반영한다.

## Apple 공용 실행 키 정합성

등록된 활성 공용 identity로 공식 앱·분석 요청 조회를 확인했다. 세부 계정 권한과 운영 대상·요청 수는 비공개 운영 증거에 보존한다. 새 키를 만들거나 기존 키를 폐기하지 않는다. `shared/apple/app-store-connect-uploader`의 기존 활성 원본을 사용하도록 SealedSecret의 Apple 세 필드만 갱신한다. 원본·이전 실행 복사본의 로컬/BeeStation 암호화 백업과 양쪽 복원 검증을 마쳤다.

운영 적용은 최종 before-deploy 검사 뒤 수행한다. SealedSecret 동기화와 실제 Secret의 공개 key ID를 먼저 확인하고 웹·worker를 같은 승인 이미지로 교체한다. 이후 실행 환경에서 앱·분석 요청을 다시 읽는다. 결과 불명이면 변경을 반복하지 않고 상태부터 확인한다. 장애 시 보호된 이전 세 필드의 실행 복사본으로 복원하며 다른 Secret 필드를 덮지 않는다. 이 변경은 새 자격증명 생성·키 회전·폐기가 아니다.

Android vitals는 오류·응답 없음의 일별 공급자 비율과 반올림 표본을 별개 지표로 보존한다. 빈 응답은 미도착이며 0을 생성하지 않는다. 공식 비율은 정확한 분자·분모가 없어 합산·자동 변화 판정·개선 이슈 근거로 사용하지 않는다. [공식 품질 보고 정의](https://developers.google.com/play/developer/reporting/reference/rest/v1beta1/vitals.crashrate/query)의 LA 달력과 최신 종료일(끝 미포함)을 지킨다.

GA4 조회 비용은 Node SDK가 반환한 세 번째 공식 응답의 job ID·처리/과금 바이트·cacheHit를 기록한다. 폴링 응답에 비용이 없으면 같은 job의 공식 metadata를 읽는다. 비용 조회 실패는 이미 관측한 행을 잃게 하지 않으며 쿼리 원장에 일부 수집과 미확인을 남긴다.

앱인토스 콘솔 수집은 2026-12-24에 끝났다. 수집 현황, 보고, 이슈 발굴은 앱인토스를 기대하지 않으며 화면은 저장된 과거 자료에 “수집 종료(2026-12-24)”를 표시한다. 수집 종료 전에 발행한 보고서를 다시 계산할 때는 발행본의 앱인토스 값을 그대로 옮긴다. 값이 사라진 것을 정정으로 보고 다시 보내지 않게 하기 위해서다.

GA4는 이벤트가 없는 날의 일별 내보내기 테이블을 만들지 않고, 첫 이벤트 전에는 데이터셋도 만들지 않는다. 원장은 이런 날을 활동 0으로 바꾸지 않고 `not_landed`로 남긴다. 수집 장애는 조회 실패와, 기준일에서 3~9일 지난 날에 내보내기 대상 스트림의 GA4 이벤트가 있는데 테이블이 없는 경우에만 낸다. 확인된 스트림 연결일 다음 날부터 센다. 스트림 이력이 없으면 속성의 연결일을 사용한다. GA4 자체 집계를 조회하지 못하면 정상으로 보지 않고 알린다. 내보내기가 도착한 적이 없고 이벤트도 없는 앱의 데이터셋 부재는 실행 이력에 `GA4_FIRST_EXPORT_PENDING`으로 기록한다.

유입경로 비율과 차원 추가 또는 삭제도 정정 판단과 변경 내역에 포함한다. 비율의 순서, MySQL JSON 객체 키 순서와 실수 직렬화의 마지막 자릿수만 달라지면 정정하지 않는다. 기존 발행본은 현재 비교 계약으로 다시 읽어 판단하므로 비교 항목 보완만으로 새 버전을 만들지 않으며, 원래 문서와 발행 지문은 수정하지 않는다.
정정 여부는 저장 지문 문자열 대신 같은 사실 항목을 비교한다. 정수 수량의 차이는 정확히 비교하고, 소수 값은 JSON 저장 과정의 기계 정밀도 오차만 허용한다. 발행본의 원래 지문과 문서는 보존한다.

오늘의 결론에 포함하는 출시 기록은 앱 이름, 마켓과 공급자가 확인한 상태로 표시한다. 공급자의 외부 버전 식별자는 앱 버전 이름이라고 추정하지 않으며, 해시와 UUID를 사용자 문구에 넣지 않는다. 관측 원장의 식별자와 상태 변경 근거는 보존한다.

`backoffice-metric-daily-reconcile`은 23:45 KST에 배포 이미지의 전용 작업(`scripts/report-correction-worker.ts`, 한도 1GiB)으로 실행한다. 한국 시간의 마지막 경과일부터 최근 8일 안에 실제 발행된 새 형식의 보고서를 최신 날짜부터 확인한다. 공식 자료의 3~7일 지연을 포함하며, 미발행 날짜와 발행 전 문서, 구 형식은 생성하거나 덮어쓰지 않는다. 같은 자료는 기존 사실 비교에서 건너뛰고, 중간 실패 뒤 다시 실행해도 먼저 정정한 날짜를 중복 발행하지 않는다. 작업 로그는 `from`, `to`, `processed`, `corrected`, 날짜별 `results`로 처리 범위를 알린다. 정정 API(`/api/admin/metric-highlights/reconcile`)는 `day=YYYY-MM-DD`로 지정한 하루만 재처리하고 날짜가 없으면 400이다. 8일보다 오래된 중요한 정정에 이 API를 사용한다.

주간 분석 여부는 보고서의 한국 시간 예정 발행일로 판단한다. 재처리한 요일 때문에 과거 일반 보고서에 주간 분석이 붙거나, 월요일 발행본의 주간 분석이 사라지지 않는다.
