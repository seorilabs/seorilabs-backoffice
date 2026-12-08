# 조물조물 GA4 집계 호출을 vzyx에서 검증한다

- 설계 v1, 2026-12-08 사용자 승인 `faf2d8f`
- 기준 Backoffice `de15c600788be2fe4bd6d5317293c56718b9ddbf`
- 대상 `seorilabs/jomul`, `ga4-aggregate.yml`, `refs/heads/main`. 저장소와 워크플로 ID는 승인된 대상의 운영 설정으로 확인한다.

## 목적과 근거

Codex 등록 예약 전에 당일 GA4 집계가 만들어지도록 vzyx가 호출 시각을 관리한다. 조물조물의 이슈 등록 회차 전에 GitHub 예약 집계가 생성되지 않은 사례를 확인했다. vzyx의 기존 `platform/backoffice-automation-scheduler`는 매분 실행하며, 최근 두 Job은 예정 시각에 시작해 각각 5초 안에 완료했다.

```mermaid
sequenceDiagram
    participant K as vzyx 스케줄러
    participant B as 기존 Backoffice
    participant G as GitHub Actions
    participant D as BigQuery
    participant C as Codex 등록 예약
    K->>B: 인증된 스케줄러 호출
    B->>B: 대상·한국 날짜·중복 확인
    B->>G: main의 GA4 집계를 dispatch
    G-->>B: 실행 ID
    G->>D: 기존 main 전용 OIDC로 집계
    G-->>B: 성공 상태와 아티팩트
    C->>G: 당일 후보 실행의 JSON을 검증하고 읽음
```

## 호출과 인증

- 기존 `/api/admin/automation/schedule` 인증 경계 안에 조물조물 전용 실행을 추가한다. 등록된 기존 vzyx 스케줄러와 Backoffice의 내부 호출 인증을 사용한다. 일반 호출자는 저장소, 브랜치, 파일, 설치 권한을 넘겨줄 수 없다.
- `seorilabs-backoffice` GitHub App의 기존 설치에서 조물조물 저장소 ID 한 개로 제한한 단기 installation token을 사용한다. 기존 `github.workflow-dispatch.write` 권한 계약의 `actions:write`, `contents:read`, `metadata:read`를 적용하고 사용 후 폐기한다. App 비밀키는 기존 Backoffice 프로세스에서만 읽는다.
- `workflow_dispatch`에 선택 입력 `dispatch_key`를 추가한다. 키는 검증된 KST 날짜를 포함하고 run 이름에 나타나므로 통신이 끊긴 후 GH 조회로 같은 작업을 식별할 수 있다. 기존 수동 호출은 입력 없이 실행할 수 있다.
- 운영 호출은 한국 시간 01:07부터 제한된 보정 시간 안에서 하루 한 번 시도한다. 기존 `AutomationOccurrence`의 고유 키로 저장소와 한국 날짜를 고정한다. API 응답이 불명확하면 그 키로 GitHub 실행을 다시 읽은 뒤 상태를 확정한다. 결과가 불명확한 상태에서는 같은 요청을 중복 전송하지 않는다. 실패는 KST 예정 시각, 성공·실패와 실행 ID를 기록한다.
- 기존 스케줄러의 나머지 작업과 오류 응답을 격리한다. 조물조물 정규 자동 호출은 초기 배포에서 비활성화한다. 1회 Job과 자연 스케줄 검증은 각각 시간과 요청 키를 한 건으로 제한한 파일럿 모드에서 수행한다. 검증 뒤 조물조물 정규 자동 호출을 활성화한다. 컷오버 전에는 기존 GitHub cron을 유지한다.

운영자는 `platform/jomul-ga4-dispatch` ConfigMap의 `config.json`으로만 이 경로를 설정한다. 파일럿은 `repositoryId`, `workflowId`와 함께 `manualDate`에 한국 날짜를, `pilotAt`에 시간대가 포함된 특정 시각을 기록한다. 정규 전환은 ID 두 개와 `daily: true`를 사용한다. 설정이 없으면 호출하지 않는다. 데이터베이스의 정의는 기록용으로만 유지하며 일반 에이전트 스케줄러에 들어가지 않도록 비활성 상태로 고정한다.

## Codex 및 아티팩트

- 기존 조물조물 이슈 등록 스케줄은 02:00 KST를 유지한다. 조물조물 `main`의 같은 날 성공한 `workflow_dispatch` 가운데 Backoffice App이 만든 실행과 날짜 키를 확인하고, SHA·스키마·데이터셋 및 아티팩트 만료 여부를 검증하도록 지침을 갱신한다.
- 전환 검증 중에는 당일 vzyx 결과를 우선하고, 없으면 기존 당일 GitHub cron 결과를 확인한다. 1회 Job 성공 뒤 이 지침을 적용해 실제 vzyx 자동 Job, GitHub 아티팩트, Codex 읽기를 연결한다. 이후 조물조물 GitHub cron과 임시 대체 조회를 제거한다. 표본·중복·설계 승인 조건은 중앙 정책을 적용한다.
- 파일럿은 아티팩트 전달 증거까지 기록한다. 제품 코드 변경, 기타 게임 추가, 광고·마켓·기기 작업과 외부 알림은 이번 범위에서 제외한다.

## 인수조건과 테스트

| 조건 | 환경 | 통과 기준 |
|---|---|---|
| 고정 경계 | 개발 환경 자동 검사 | 조물조물 main의 워크플로 한 개만 호출. 잘못된 대상과 권한은 실패 |
| 날짜와 재실행 | 개발 환경 자동 검사 | KST 경계, 중복 스케줄과 API 응답 유실에서 동일 키의 중복 호출 방지 |
| 기존 기능 | Backoffice CI | 타입 검사, 린트, 빌드 및 기존 스케줄러 회귀 검사 |
| 1회 파일럿 | vzyx 수동 Job | API 실행 ID, GitHub 호스팅 성공, 단기 인증과 실제 JSON 확인 |
| 자동 흐름 | vzyx 자동 Job과 Codex | Job 예정·시작과 실행 ID, 코덱스의 당일 아티팩트 조회 결과가 연결됨 |

검사는 L1 개발 환경과 서버 실행 근거로 수행한다. Backoffice 변경은 해당 서비스의 운영 vzyx 배포까지, 조물조물은 워크플로 PR 병합까지 적용한다. 첫 단계에는 조물조물 전용 입력을 반영하고 Backoffice를 비활성화 상태로 배포한 뒤 1회 검증을 시작한다. 자동 연결까지 검증하면 조물조물만 전환한다. 문제가 있으면 전용 활성화 설정을 내리고 조물조물 GitHub cron과 대응 지침을 복원한다.
