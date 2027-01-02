# Expo 앱의 빌드 대상 탐지 v1

- 상태: 2027-01-03 사용자가 공개 저장소 앱 9개를 관리 대상으로 “지정해라”라고 지시했다. 지정을 끝내는 데 필요한 변경이다.
- 실행: [#635](https://github.com/seorilabs/seorilabs-backoffice/issues/635), [#637](https://github.com/seorilabs/seorilabs-backoffice/issues/637)
- 범위: 저장소 탐지의 React Native 분기. DB 구조, 화면, 설정 계약은 그대로다.

## 확인한 사실

spoollog를 먼저 지정했더니 분류는 기록됐지만 탐지가 `BUILD_TARGET_MISSING`으로 끝났다. 9개 앱은 모두 Expo를 쓰고 `android/`와 `ios/` 폴더를 빌드할 때 만든다. 탐지기는 `android/app/build.gradle`과 Xcode 프로젝트만 읽어서 빌드 대상을 찾지 못한다. 앱 식별자는 `apps/mobile/app.config.ts`에 환경 변수의 기본 문자열로 적혀 있다.

## 바꾸는 것

1. 네이티브 폴더가 하나도 없고 `expo`에 의존하는 앱은 같은 폴더의 `app.config.ts`를 읽는다.
2. `android.package`와 `ios.bundleIdentifier`의 문자열, 또는 그 값이 가리키는 상수의 기본 문자열만 받는다.
3. 식별자가 둘 이상이면 `BUILD_IDENTITY_AMBIGUOUS`, 하나도 없으면 지금처럼 `BUILD_TARGET_MISSING`으로 남긴다.
4. 6시간마다 도는 앱 목록 갱신은 찾은 식별자만 쓴다. 지금은 `play-store/google-play.config.json`이 없는 저장소의 Play 패키지를 빈 값으로 덮어써서, 탐지가 채운 값이 지워진다. Play에 등록된 iron-pass가 이 때문에 비어 있다.

탐지 계약 버전은 올리지 않는다. 올리면 모든 저장소의 설정 연결을 다시 만들어야 하는데, 결과가 바뀌는 것은 지금까지 빌드 대상이 없다고 끝난 Expo 앱뿐이다.

## 대안

| 안 | 판단 |
| --- | --- |
| 저장소마다 생성한 `android/` 폴더를 올린다 | 기각. 9개 앱의 빌드 방식을 바꾸고 생성물을 따로 관리해야 한다. |
| `app.config.ts`를 실행해서 값을 얻는다 | 기각. 백오피스가 저장소의 코드를 실행하게 된다. |
| `play-store/google-play.config.json`을 읽는다 | 기각. 스토어 등록 자료이고 iOS 값이 없다. 빌드가 쓰는 값은 `app.config.ts`다. |

## 인수조건

- AC1 네이티브 폴더가 없는 Expo 앱에서 Android와 iOS 식별자를 읽고 근거 파일을 기록한다.
- AC2 네이티브 폴더가 있으면 그 값만 쓴다.
- AC3 함수로 만든 값, 둘 이상의 값, Expo가 아닌 앱은 확인 필요로 남긴다.
- AC4 대상 9개 저장소의 최신 main에서 읽은 패키지 이름이 Play 계정의 이름과 같다.
- AC5 배포 뒤 9개 앱이 관리 대상으로 전환된다.
- AC6 목록 갱신이 값을 못 찾은 식별자를 지우지 않고, iron-pass의 Play 패키지가 다음 갱신 뒤에도 남는다.

L1 서비스 런타임에서 단위 시험과 실제 저장소 읽기로 AC1~AC4를, 운영에서 AC5와 AC6을 확인한다.
