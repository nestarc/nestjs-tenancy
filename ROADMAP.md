# @nestarc/tenancy 1.0.0 로드맵

2026-12-26 설계안 · [0.16.7](./CHANGELOG.md#0167---2026-12-18) 기준 · [main 커밋 ec1c4c6](https://github.com/nestarc/nestjs-tenancy/commit/ec1c4c6957524cc8d4ac26ba8881a8fe4335b33a)

**목표는 NestJS·Prisma·PostgreSQL 앱에 `@nestarc/tenancy` 하나만 추가해 기존 인증과 권한 체계를 유지하면서 테넌트별로 데이터를 격리하는 것이다.** 신규 앱과 기존 앱 모두 같은 API에서 고객사 A와 B가 각각 자기 데이터만 조회·변경하는 결과를 재현해야 한다. 워커, 트랜잭션, 연결 재사용에서도 이 경계를 지킨다.

**다른 Nestarc 패키지는 모두 선택 사항이다.** 설치, 빌드, 테스트, 문서 예제, 업그레이드, npm 배포를 Tenancy 저장소 단독으로 완료할 수 있어야 한다. 다른 패키지의 버전 변경이나 출시를 기다리지 않는다. 함께 사용하는 앱의 버전 제약과 통합 테스트는 [선택 연동 가이드](./OPTIONAL-INTEGRATIONS.md)에서 관리한다.

## 1. 출시 순서

구현 담당 1명과 리뷰어 1명을 가정한 **7주 제안**이다. 패키지 담당자가 구현과 배포를 맡고 리뷰어가 실제 앱과 DB에서 결과를 확인한다. 주차는 예상치이며 다음 단계 진행 여부는 각 행의 완료 기준으로 정한다.

| 시점 | 목표 | 완료 기준 |
| --- | --- | --- |
| 1주차 | **독립 설치와 출시 절차 확립** | 로컬 구현·검증 완료. 필수 CI 분리(T1), 선택 의존성 없는 설치와 워커 주입(T2)을 회귀 테스트로 확인했다. |
| 2~3주차 | **0.17.0** · Prisma 트랜잭션 이관 | 로컬 후보 구현·필수 검증 완료. 두 트랜잭션 경로의 격리·롤백과 0.16.7 복구를 확인했다. RPC는 0.x 동작을 유지한다. |
| 4주차 | **1.0.0-rc.0** · RPC 기본값 전환 | T4에서 수신 ID 검증을 HTTP와 맞추고 T5에서 공개 API를 동결한다. 필수 검사를 통과한 후보를 `next`로 배포한다. |
| 5~6주차 | **출시 후보(RC) 검증** | T6에서 신규 앱·기존 앱·워커의 전환과 복구를 확인한다. 마지막 런타임 동작 변경부터 14일간 관찰한다. |
| 7주차 | **1.0.0 정식 출시** | 정식 버전으로 다시 패키징한다. 출시 체크리스트를 통과한 파일을 `latest`로 배포한 뒤 npm에서 재설치한다. |

트랜잭션과 RPC 변경은 [0.16.0 변경 이력](./CHANGELOG.md#0160---2026-08-30)에 예고한 순서를 지킨다. 두 변경을 나누면 기존 앱이 DB 접근 경로와 메시지 처리 경로를 따로 검증하고 복구할 수 있다.

## 2. 독립성을 먼저 검증한다

### T1. 다른 Nestarc 패키지 없이 배포할 수 있게 한다

**변경 전** — 기준 커밋에서 빌드한 0.16.7 압축 파일의 `dist` 내 JavaScript와 타입 선언 132개, 루트와 [독립 스타터](https://github.com/nestarc/nestjs-tenancy/blob/ec1c4c6957524cc8d4ac26ba8881a8fe4335b33a/examples/starter/package.json)의 의존성 목록과 잠금 파일에서 다른 Nestarc 패키지 참조가 발견되지 않았다. [기존 CI 17개 작업](https://github.com/nestarc/nestjs-tenancy/actions/runs/51591001752)은 모두 통과했지만 릴리스 워크플로가 연동 검사까지 요구했다.

**1주차에 적용한 변경**

1. [필수 CI](./.github/workflows/ci.yml)는 7개 작업을 버전 조합별로 총 15회 실행한다. 타입·린트·커버리지·빌드, 실제 배포 파일 설치, 문서와 독립 앱, PostgreSQL·PgBouncer·Redis 회귀 검사를 유지했다. 기본 앱에는 Redis가 필요 없다.
2. [선택 CI](./.github/workflows/integrations.yml)로 연동 검사를 옮겼다. [NestJS 10 실행기 테스트](./test/ecosystem/ecosystem-e2e-runner.spec.ts)와 [NestJS 11 실행기 테스트](./test/ecosystem/modern-ecosystem-e2e-runner.spec.ts)의 타입 검사·린트·Jest도 분리했다.
3. [릴리스 워크플로](./.github/workflows/release.yml)는 필수 CI와 릴리스 출처를 검증한다. [워크플로 테스트](./test/release-workflow.spec.ts)는 필수 작업 목록, 실행 수, DB 서비스 수, 배포 의존성을 검사한다. 확인 당시 GitHub의 `main` 브랜치에 선택 작업을 요구하는 병합 규칙은 없었다.
4. [독립성 회귀 검사](./scripts/test-package-consumer.js)는 배포 파일의 의존성, 공개 선언과 실행 코드의 모듈 참조, 독립 앱의 설치 트리를 확인한다. Tenancy 외의 `@nestarc/*` 패키지 참조나 설치를 발견하면 실패한다.

| 배포 모의 실행 | 예상 판정 |
| --- | --- |
| 필수 검사 성공, 선택 검사 미실행·실패·취소 | 배포 가능 |
| 필수 검사 하나라도 실패·미완료 | 배포 중단 |
| 선택 검사에서 발견한 문제가 Tenancy 단독으로도 재현되고 공개 계약을 위반 | 핵심 회귀 테스트를 추가하고 수정할 때까지 배포 중단 |

### T2. 최소 설치와 워커 주입을 고친다

**최소 설치 기준**은 [package.json](./package.json)의 필수 peer인 `@nestjs/common`, `@nestjs/core`, `@prisma/client`, `reflect-metadata`, `rxjs`와 Tenancy다. 실행하는 앱에 필요한 HTTP 어댑터, Prisma 드라이버 등은 별도로 준비한다. 다른 Nestarc 패키지와 선택적 캐시·이벤트·OpenTelemetry 패키지를 모두 뺀 상태에서 설치부터 검증한다.

기준 커밋을 빌드해 만든 0.16.7 `.tgz`를 독립 앱에 설치했다. Node 24.23.0, npm 11.21.3, NestJS 11.2.1, Prisma Client 7.10.1, TypeScript 5.9.3, Node16 모드에서 다음 두 사례를 재현했다.

| 변경 전 재현 결과 | 적용한 변경 | 검증 결과 |
| --- | --- | --- |
| [최소 설치 예제](./test/package-consumer/fixture/templates/root-without-cache.ts)에서 OpenTelemetry를 빼면 `skipLibCheck: false`에서 `TS2307`이 발생했다. | [span 타입](./src/telemetry/span.ts)을 자체 선언하고 루트에서 타입으로 내보냈다. [패키지 검사](./scripts/test-package-consumer.js)와 [호환성 검사](./scripts/test-peer-compat.js)에 선택 의존성이 없는 구성을 추가했다. | 캐시·이벤트·OpenTelemetry 없이 루트와 `/testing` 컴파일·실행, 소비자의 선언 파일 생성과 CLI 검사를 통과했다. OpenTelemetry 1.9.1을 설치한 구성에서는 span 타입의 양방향 호환성과 동작도 확인했다. |
| 다른 모듈의 워커에 `TenancyService` 주입은 성공했지만 `TenancyContext` 주입은 동기·비동기 등록 모두 실패했다. | [Nest 모듈](./src/tenancy.module.ts)에서 기존 컨텍스트를 내보내고 [호환성 테스트](./test/compat/fixture/src/smoke.ts)에 별도 워커 모듈을 추가했다. | `forRoot`와 `forRootAsync` 모두 공급자를 따로 등록하지 않고 부팅됐다. 병렬 작업 A·B 격리와 예외 발생 후 컨텍스트 정리를 확인했다. |

### 1주차 로컬 검증 기록

2026-12-26에 기준 커밋에 변경을 적용한 작업 트리에서 검증했다. 버전은 0.16.7로 유지했다. 원격 워크플로 실행과 npm 배포는 이번 검증 범위에서 제외했다.

- 선택 연동 워크플로, 실행기와 테스트 앱을 제외한 복사본에서 Node 22.23.4로 타입 검사·린트·커버리지·빌드를 통과했다. 핵심 테스트 979개와 선택 테스트 45개는 서로 독립적으로 실행했다.
- 패키지 설치 2개 구성과 NestJS 10·11·12 × Prisma 6·7 조합 6개를 확인했다. NestJS 12 스타터의 임시 복사본에서 배포본과 선택 의존성 없는 로컬 수정본으로 각각 A·B 조회, 교차 접근 거부, 쓰기 격리를 검증했다.
- 일회성 DB에서 문서 예제, PostgreSQL 42개, 실제 워커 트랜잭션과 Redis 3개를 확인했다. PgBouncer는 Prisma 6.19.3에서 22개, 7.10.1에서 18개가 통과했다. 버전 전용 사례는 해당 버전에서만 실행했다.

다음 배포 때 `nestarc.dev/packages/tenancy/` 아래 `index.md`, `installation.md`, `testing.md`, `migration.md`, `agent-guide.md`와 한국어 문서에 최소 설치, span 타입, 워커 주입 지원 버전을 반영하고 생성 API 문서를 갱신한다.

## 3. 사용자에게 영향을 주는 두 변경

### T3. 0.17.0에서 Prisma 비공개 API 의존을 제거한다

[기존 제거 결정](https://github.com/nestarc/nestjs-tenancy/blob/ba295fd49c9dc0f406986385b583f5325611c782/docs/2026-08-30-deprecated-api-removal-adr.md)에 따라 [확장 옵션](./src/prisma/prisma-tenancy.extension.ts)에서 `interactiveTransactionSupport`를 제거했다. `_createItxClient`와 `__internalParams`에 의존하는 실행 경로도 삭제했다. [이관 예제](./README.md#migrating-transactions-to-0170)는 두 버전에서 모두 사용할 수 있다.

| 지금 사용하는 방식 | 0.16.7에서 미리 할 변경 | 검증할 결과 |
| --- | --- | --- |
| 일반 모델 쿼리만 사용 | 기존 확장을 유지하고 명시한 `interactiveTransactionSupport: false`를 지운다. | 일반 쿼리의 기본 `failClosed: true`와 테넌트별 조회 결과가 유지된다. |
| 새 트랜잭션을 열어 여러 쿼리 또는 raw SQL을 실행 | 확장을 적용하지 않은 원본 클라이언트로 `tenancyTransaction()`을 호출한다. | 콜백의 `tx`로만 실행한다. 삽입 시 테넌트 필드를 명시하고 실패 시 전체 쓰기가 취소된다. |
| 앱의 서비스가 트랜잭션의 시작과 종료를 관리 | 기존 `$transaction()` 호출에 [tenancyTransactionCallback()](./src/prisma/tenancy-transaction.ts)으로 감싼 콜백을 넘긴다. 새 트랜잭션을 중첩하지 않는다. | 바인딩 결과가 숫자 1일 때만 작업한다. 다른 테넌트가 이미 설정됐으면 콜백을 호출하지 않는다. 두 번째 쓰기가 실패하면 첫 번째 쓰기도 취소된다. |

[PostgreSQL 워커 예제](./test/compat/fixture/templates/background.ts)에서는 앱이 Prisma 트랜잭션을 직접 관리한다. 이 예제로 테넌트 충돌 시 업무 콜백 호출 0회, 실패 시 반영된 변경 0건, A·B가 작업을 마친 뒤 재사용한 연결에서 이전 테넌트의 행 0건을 검증한다.

설치한 패키지의 타입 테스트에서는 삭제한 옵션의 `true`와 `false`를 모두 거부한다. JavaScript에서 `true`가 남아 있으면 확장 생성 중 대체 API를 안내하며 중단한다. 기존 JavaScript의 `false`는 무시한다. [PostgreSQL](./test/e2e/prisma-extension.e2e-spec.ts)과 [PgBouncer](./test/e2e/pgbouncer/pgbouncer.e2e-spec.ts)의 기존 자동 감지 테스트를 두 헬퍼로 이전했다.

### 2~3주차 로컬 검증 기록

2026-12-26에 `3873502` 기반 작업 트리에서 만든 `@nestarc/tenancy@0.17.0` 후보를 검증했다. npm 배포와 원격 CI 실행은 포함하지 않았다.

| 검사 | 결과 |
| --- | --- |
| 타입·린트 2종·빌드·커버리지 | Node 24.23.0과 선택 연동 파일을 뺀 Node 22.23.4에서 핵심 테스트 각 980개 통과. 구문 98.15%, 분기 96.43%, 함수 100%, 줄 98.78% |
| PostgreSQL 16 | 46개 통과. 두 API에서 A·B 동시 읽기·쓰기, raw SQL, 타 테넌트 수정·삭제 0건, 교차 삽입 거부 후 첫 쓰기 롤백 확인 |
| PgBouncer | Prisma 6.19.3의 native·PrismaPg 55개와 Prisma 7.10.1의 PrismaPg 31개 통과. 단일·병렬 연결, 타임아웃, 재연결, 테넌트 충돌 검증 |
| 패키지 | 동일 파일로 최소·전체 구성 2개, NestJS 10·11·12 × Prisma 6·7 조합 6개와 실제 DB 워커를 검증. 9회 모두 설치 잠금 파일의 SHA-512 값 일치 |
| 예제 및 복구 | HTTP/API 예제 21개와 이전 예제 컴파일, 일회성 DB의 `doctor --active`와 Redis 3개 통과. [스타터](./examples/starter/verify.ts)에서 0.16.7 → 0.17.0 → 0.16.7을 검증하고 원래 잠금 파일과 대조 |
| 두 버전 동시 실행 | 동일 DB에서 각 버전이 상대 버전의 같은 테넌트 쓰기를 조회했다. 교차 삽입이 거부된 트랜잭션의 변경은 0건이었고 0.17.0 클라이언트 종료 후에도 0.16.7로 읽기·쓰기가 가능했다. |

검증한 `nestarc-tenancy-0.17.0.tgz`의 무결성 값은 `sha512-3SPH+rBGN7/MPdQxduLUAwlRBv9/XueaqMT1Aiq3RCUF9VWwMXmWXUFlK44adkvIlcX4Cl+mJbo9q2hy1naDmQ==`이다. 새로 패키징하면 해당 파일로 다시 검증한다.

배포 후 스타터의 0.16.7 고정 버전과 잠금 파일을 갱신한다. 사이트의 설치·이전·에이전트 가이드와 한국어 번역에 자동 감지 제거, 원본 Prisma 클라이언트 사용, 명시적 테넌트 필드와 복구 방법을 반영한다. 공개한 태그 기준으로 API 문서를 다시 생성한다.

### T4. 1.0.0에서 RPC 기본 검증을 HTTP와 맞춘다

[기존 RPC 결정](https://github.com/nestarc/nestjs-tenancy/blob/ba295fd49c9dc0f406986385b583f5325611c782/docs/2026-08-29-rpc-tenant-validation-compatibility-adr.md)에 따라 Kafka·Bull·gRPC의 [수신 인터셉터](./src/propagation/tenant-context.interceptor.ts)에만 기본값 변경을 적용한다. HTTP의 [기본 규칙](./src/tenancy.constants.ts)은 하이픈으로 구분된 8-4-4-4-12자리 16진수다. UUID 버전이나 variant까지 검사하지 않는다.

| 수신한 값과 설정 | 0.17.x까지 | 1.0.0부터 |
| --- | --- | --- |
| UUID 형식, 검증기 생략 | 컨텍스트 복원 | 동일 |
| `org_acme` 같은 비어 있지 않은 문자열, 검증기 생략 | 컨텍스트 복원 | 형식 오류로 거부하고 핸들러를 호출하지 않는다. |
| 명시적 동기·비동기 검증기 | 성공하면 복원한다. `false`면 거부하고 예외는 원래 오류를 전달한다. | 동일 |
| ID 누락 또는 빈 값 | 기본은 빈 컨텍스트에서 진행한다. 진단 객체를 연결한 경우 `warn`은 경고하고 `throw`는 중단한다. | 동일 |

**UUID 이외의 ID를 쓰는 팀은 0.16.7에서 각 수신 인터셉터에 도메인 규칙을 담은 `validateTenantId`를 먼저 배포한다.** HTTP 모듈 설정을 자동 상속하지 않는다. 격리된 테스트 환경에서 지연 작업, 재시도, 실패 큐의 과거 메시지 형식까지 재현한 뒤 워커를 순차 교체한다. 이 변경만으로 ID 저장 형식과 DB 열 타입을 바꿀 필요는 없다.

[회귀 검사](./test/tenant-context-interceptor.spec.ts)는 세 전송 방식에서 잘못된 ID가 `missingContext.policy`와 무관하게 `BadRequestException`으로 거부되는지 확인한다. 거부된 원본 값은 RPC 진단에 기록하지 않는다. 구독 취소·오류·재시도 뒤 이전 테넌트나 우회 상태가 남지 않아야 한다. 직접 호출한 `TenancyContext.run()`과 송신 측 전파 동작은 유지한다.

## 4. 1.x 공개 API와 지원 정책

### T5. 첫 RC에서 호환성 기준을 확정한다

| 영역 | 1.0 권장 범위 | 검증 기준 |
| --- | --- | --- |
| 패키지와 런타임 | [현재 선언](./package.json)을 유지한다. Node `^22.23.4 \|\| ^24.22.1`, NestJS 10·11·`^12.0.1`, Prisma 6·7, CommonJS 진입점을 지원 대상으로 둔다. | NestJS 3개 계열 × Prisma 2개 계열의 설치·타입·부팅 검사를 유지한다. NestJS 12는 NodeNext를 쓴다. 6개 조합의 모의 트랜잭션 검사와 실제 DB 검증 결과를 구분한다. |
| 공개 API | [루트](./src/index.ts), [cache](./src/cache/index.ts), [testing](./src/testing/index.ts)의 타입·호출 규약, DI 토큰, 오류 클래스, 이벤트 이름과 필드를 고정한다. 내부 경로와 `@internal` 표시는 지원 범위에서 제외한다. | 정식판의 공개 선언과 런타임 export 목록을 저장한다. 이후 PR에서 차이를 비교하고 [사용자 코드 예제](./test/public-api.spec.ts)를 컴파일한다. |
| 인증과 격리 | 앱이 사용자·생산자를 인증하고 테넌트 권한을 확인한다. 패키지는 컨텍스트를 전달하고 일반 Prisma 모델 쿼리에 기본 차단을 적용한다. 행 접근은 [PostgreSQL RLS 정책](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)이 결정한다. | 테이블 소유자가 아니며 `SUPERUSER`·`BYPASSRLS` 권한이 없는 앱 역할로 검사한다. `@BypassTenancy()`, `withoutTenant()`, `sharedModels`는 DB 권한을 부여하지 않는다. raw SQL은 명시적 트랜잭션으로 검사한다. |
| 데이터와 캐시 | 기본 설정 키 `app.current_tenant`, TEXT·UUID 정책, 전파 필드와 캐시·리소스 키 형식을 유지한다. 0.16.7에서 별도 DDL 변경이나 키 교체 없이 이관하는 것이 목표다. | 구버전·신버전 인스턴스를 함께 실행해 읽기·쓰기와 캐시 분리를 검증한다. 개인화 응답은 앱에서 사용자·권한별로 분리하거나 캐시를 끈다. |
| CLI | 대화형 `init`, 정적 `check`, 단일·일괄 `doctor`의 [JSON 스키마 v1과 종료 코드](./src/cli/doctor-contract.ts)를 유지한다. | 정상 0, 발견 사항 1, 실행 오류 2를 `doctor`에서 검증한다. 기존 manifest와 JSON 소비자 테스트를 통과하고 연결 문자열이 출력되지 않아야 한다. |

**유지보수 정책 제안** — [SemVer](https://semver.org/lang/ko/)에 따라 수정은 patch, 호환 기능은 minor, 공개 API 제거·기본 동작의 비호환 변경은 다음 major에서 한다. 사용 중단은 대체 예제와 함께 먼저 공지한다. 현재 [보안 정책](./SECURITY.md)에 따라 0.17.0 정식 출시 시 0.16.x 지원을 종료한다. 1.0 출시 후에는 최신 1.x minor를 유지하고 0.17.x에 한해 90일간 치명적 보안 수정만 제공하는 안을 RC 전에 확정한다. 0.17.x 후속 배포에는 `legacy` 태그를 사용한다.

## 5. 출시 판단과 복구

### T6. 세 가지 앱에서 전환과 복구를 검증한다

**기본 예제는 한 가지 흐름으로 통일한다.** 앱이 사용자를 인증하고 소속을 확인한 뒤 Tenancy가 현재 테넌트를 Prisma 트랜잭션에 설정한다. PostgreSQL이 RLS 정책으로 행 접근을 제한한다. README, CLI 생성 코드, `llms.txt`, 공식 사이트와 에이전트 가이드는 이 흐름만으로 첫 조회와 쓰기를 완료할 수 있게 한다. 외부 트랜잭션 사용법은 일반 Prisma 예제로 설명하고 추가 연동 예제는 별도로 안내한다.

0.16.7 사용자는 두 변경을 각각 검증할 수 있도록 0.17.x를 거쳐 전환하는 경로를 권장한다. 구 옵션을 이미 제거하고 RPC 검증기를 적용한 앱은 1.0으로 바로 올리는 경로도 시험한다. 이때 NestJS나 Prisma의 메이저 버전은 고정한다.

| 앱 | 출시 전에 시연해야 할 결과 |
| --- | --- |
| 신규 NestJS 12 스타터 | 빈 디렉터리에서 설치한다. Alice→A와 Bob→B는 각각 자기 행만 받고 Alice→B는 403, 인증 실패는 401이다. 앱의 권한 확인과 DB의 교차 쓰기 거부를 독립적으로 검사한다. |
| 기존 NestJS 11 앱 | 세션 쿠키 인증과 기존 멤버십 검사를 유지한 채 목록 API 한 곳을 이관한다. 세션 만료, 다른 조직 선택, 정상 조회, 쓰기 실패 후 롤백을 0.16.7·0.17.x·1.0 후보에서 비교한다. |
| UUID 외의 ID를 쓰는 워커 | 구버전에서 검증기를 먼저 배포한다. 신규·지연·재시도 메시지를 혼합해 권한을 매번 다시 확인한다. 잘못된 형식의 작업 실행과 다른 테넌트에 대한 변경은 각각 0건이어야 한다. |

RC 관찰 기간에는 같은 입력으로 0.17.x와 후보 버전의 RPC 거부 건수, 재시도·실패 큐 건수, 트랜잭션 실패 건수를 비교한다. 의도한 형식 거부와 정상 메시지 손실을 구분한다. 조회 지연은 [기존 벤치마크](./benchmarks/README.md)의 전용 일회성 DB에서 단건·목록별 평균과 p95를 비교하고, 환경과 원본 결과를 함께 남긴다.

### 배포 체크리스트

아래 항목은 다른 Nestarc 패키지를 설치하지 않고 검증한다. DB가 필요한 검사는 모두 전용 일회성 환경에서 실행한다.

- [ ] **소스 품질** — 타입 검사, 일반·타입 기반 린트, 빌드와 단위 테스트를 통과한다. [전체 커버리지 하한](./scripts/test-coverage.js)은 구문·줄 98%, 분기 95%, 함수 100%를 유지한다.
- [ ] **독립 설치** — 깨끗한 환경에서 버전별로 한 번 만든 `.tgz`와 무결성 값을 기록한다. `npm run test:package -- --tarball <file.tgz>`와 `npm run test:compat -- --tarball <file.tgz>`에 같은 파일을 전달한다. 최소 구성과 6개 호환 조합에서 `--strict-peer-deps`, `npm ls`, `skipLibCheck: false`, Nest 부팅과 CLI 실행을 검증한다.
- [ ] **실제 DB 격리** — PostgreSQL에서 컨텍스트 없는 모델 쿼리 거부, A·B의 동시 읽기·쓰기, 테넌트 충돌, 실패 시 롤백을 검증한다. `test:compat:postgres`로 워커 동작을, Prisma 6·7의 고정 PgBouncer transaction 모드로 커밋·롤백·타임아웃 후 연결 재사용을 확인한다.
- [ ] **신규·기존 앱** — `npm run test:docs:e2e`로 [NestJS 11 예제](./examples/quickstart/README.md)를 확인한다. NestJS 12 스타터는 현재 0.16.7에 고정돼 있으므로 임시 복사본에서 후보 파일로 교체해 검증한다. 두 앱과 워커의 전환·복구 결과를 남긴다.
- [ ] **출시 준비** — 버전별 변경점·이관 예제·지원 종료일을 검토한다. [기존 출처 검증](./scripts/verify-release.js)에 GitHub 사전 출시 표시와 버전의 일치 검사를 더한다. 승인된 버전별 [npm 태그](https://docs.npmjs.com/cli/v11/commands/npm-publish/#tag)로 검증한 압축 파일을 그대로 배포한다.

**출시 중단 조건**은 다른 테넌트의 데이터 노출·변경 1건 이상, 롤백 뒤 남은 변경, 유효한 메시지 손실, 필수 설치·검사 실패, 미고지 호환성 변경이다. 수정한 후보로 실패 시나리오와 필수 검사를 다시 실행한다.

**배포 후**에는 npm 무결성과 태그를 대조한다. 스타터의 버전과 잠금 파일을 갱신하고 빈 환경에 다시 설치해 세 요청과 쓰기를 재검증한다. npm 버전과 Git 태그가 공개되면 [사이트 절차](https://github.com/nestarc/nestarc.dev/blob/33028189c73355da22b4885ae73b539250dab3dc/README.md#tenancy-documentation-corrections)에 따라 `npm run api:generate -- tenancy`와 `npm run docs:check`를 실행한다.

**장애 시 복구** — 영향을 받는 경로와 워커를 멈추고 마지막 통과 버전의 앱 이미지·잠금 파일·설정을 함께 복원한다. A/B 격리, `check`, `doctor --active`를 재확인한 뒤 보류 메시지를 선별해 재처리한다. 이미 배포된 버전에 결함이 있으면 `latest`를 검증된 버전으로 복구하고 새 패치를 발행한다. 버전을 고정한 앱에는 별도 업데이트가 필요하다.

## 6. 1.0 이후로 넘길 일

| 후보 | 다시 검토할 조건 |
| --- | --- |
| Prisma 8, Node 26, 관리형 풀러 | 대상 버전·제공자별 실제 DB에서 동일 연결, 격리, 롤백, 재사용을 검증할 수 있을 때 |
| 다른 ORM, 테넌트별 스키마·DB | 현재 구조로 해결되지 않는 사용자 사례와 전용 마이그레이션·운영 설계가 있을 때 |
| WebSocket 수신, 테넌트 관리 API | 연결·재접속·권한 변경 시의 인증 주체와 책임 범위가 정의될 때 |

도입 편의성은 별도로 측정한다. 처음 사용하는 개발자 5명 중 4명이 도움 없이 10분 안에 스타터의 세 요청을 확인하는 것을 목표로 삼는다. 목표에 못 미치면 첫 실패 단계부터 개선한다. 이 수치는 사용성 실험의 제안값이며 정식 출시의 필수 조건에는 포함하지 않는다.
