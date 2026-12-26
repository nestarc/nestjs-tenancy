# @nestarc/tenancy 선택 연동 가이드

[Tenancy 1.0.0 로드맵](./ROADMAP.md)과 별도로 관리하는 호환성 검증 계획이다. 다른 Nestarc 패키지를 함께 쓰는 앱에만 적용한다. 연동 패키지의 출시 일정과 테스트 결과는 Tenancy의 0.17.0, 출시 후보(RC), 1.0.0 배포 조건에 포함하지 않는다.

## 필요한 기능이 있을 때만 선택한다

| 앱에 필요한 기능 | 선택 패키지 | 해당 조합에서 확인할 동작 |
| --- | --- | --- |
| 변경 이력 기록 | `@nestarc/audit-log` | 외부 트랜잭션에서 테넌트가 일치하고 기록 실패 시 업무 변경도 취소된다. |
| 논리 삭제와 복구 | `@nestarc/soft-delete` | A가 B의 행을 삭제하거나 복구할 수 없다. |
| 조직별 역할과 권한 | `@nestarc/rbac` | 같은 사용자라도 조직별로 허용한 작업만 수행한다. |
| 수신 메시지 중복 처리 방지 | `@nestarc/inbox` | 재시도해도 업무 변경이 중복되지 않고 다른 조직의 처리 상태와 섞이지 않는다. |

인증과 권한 검사는 앱의 기존 구현을 계속 사용할 수 있다. `tenancyTransactionCallback()`은 일반 Prisma 트랜잭션을 지원하므로 위 패키지가 없어도 쓸 수 있다.

## 0.16.7 검토 시점의 버전 제약

아래 표는 각 저장소의 태그별 `package.json`을 [node-semver의 기본 규칙](https://github.com/npm/node-semver#prerelease-tags)으로 비교한 결과다. 두 패키지를 **함께 설치할 때** 적용되는 범위다. '허용'은 버전 조건만 충족한다는 뜻이며 실행 호환성은 별도 검증이 필요하다.

| 확인한 패키지 버전 | tenancy 선택적 peer 범위 | 0.17.0 | 1.0.0-rc.0 | 1.0.0 |
| --- | --- | --- | --- | --- |
| soft-delete [0.7.5](https://github.com/nestarc/nestjs-soft-delete/blob/v0.7.5/package.json) · [0.7.6](https://github.com/nestarc/nestjs-soft-delete/blob/v0.7.6/package.json) | `^0.15.0 \|\| ^0.16.0` | 불가 | 불가 | 불가 |
| audit-log [0.7.0](https://github.com/nestarc/nestjs-audit-log/blob/v0.7.0/package.json) · [0.8.0](https://github.com/nestarc/nestjs-audit-log/blob/v0.8.0/package.json) | `>=0.1.0` | 허용 | 불가 | 허용 |
| [rbac 0.2.2](https://github.com/nestarc/rbac/blob/v0.2.2/package.json) 및 기존 테스트의 0.2.0·0.2.1 | `>=0.1 <1` | 허용 | 불가 | 불가 |
| [inbox 0.2.0](https://github.com/nestarc/inbox/blob/v0.2.0/package.json) | `^0.16.2` | 불가 | 불가 | 불가 |

**이미 조합을 사용하는 앱**에서는 잠금 파일과 `npm ls`로 실제 버전을 먼저 확인한다. 허용 범위를 벗어나면 해당 앱은 기존 검증 조합을 유지하고 호환 버전과 보안 지원 기한을 함께 검토한다. 강제 설치로 충돌을 숨기지 않는다. RC는 같은 버전대의 사전 출시 버전을 허용하는지도 확인한다.

## 선택 검증을 운영하는 방법

[선택 연동 워크플로](./.github/workflows/integrations.yml)는 [필수 CI](./.github/workflows/ci.yml)와 분리했다. 수동 실행과 매주 월요일 04:17 UTC 정기 실행을 지원한다. 네 작업은 각각 실패를 보고하며 npm 배포 권한이 없다. 선택 검사 결과가 Tenancy 릴리스를 차단하지 않는다.

로컬에서는 `npm run test:integrations`로 워크플로와 실행기 테스트의 타입 검사·린트·Jest를 실행한다. 실제 DB 검사는 Docker를 준비하고 아래 명령을 각각 실행한다.

| 대상 | 명령 |
| --- | --- |
| Tenancy 0.16.1 · NestJS 10 · Prisma 6 | `npm run test:e2e:ecosystem:published-only` |
| Tenancy 0.16.1 · NestJS 11 · Prisma 7 | `npm run test:e2e:ecosystem:modern:published-only` |
| 로컬 Tenancy 배포 파일 · 감사 기록과 삭제·복구 | `npm run test:e2e:audit-lifecycle` |

### 0.17.0 후보 검증 결과

2026-12-26에 Node 24.23.0에서 실행기·워크플로 테스트 45개가 통과했다. 공개 조합의 PostgreSQL 테스트 각 3개는 잠금 파일에 고정한 Tenancy 0.16.1의 결과다.

**선택 연동 한 건은 설치 단계에서 실패했다.** `npm run test:e2e:audit-lifecycle`에서 `audit-log@0.7.0`과 함께 설치하는 `soft-delete@0.7.5`가 Tenancy 0.17.0을 허용하지 않아 npm이 `ERESOLVE`를 반환했다. 0.7.6의 peer 범위도 같다. 강제 설치는 하지 않았으며 이 조합의 0.17.0 DB 동작은 미검증이다.

같은 검사에 공개된 Tenancy 0.16.7 파일을 전달하면 PostgreSQL 격리와 감사 기록 실패 시 롤백이 통과했다. 이 조합을 쓰는 앱은 호환 버전이 나올 때까지 기존 조합의 지원 기한을 검토한다. 새 버전이 나오면 엄격 설치와 DB 검증을 다시 실행한다.

| 검증 대상 | 기존 검사와 후속 작업 |
| --- | --- |
| 공개된 패키지 조합 | [NestJS 10·Prisma 6](./test/ecosystem/fixture/README.md)과 [NestJS 11·Prisma 7](./test/ecosystem/modern-fixture/README.md)의 기존 잠금 파일을 보존한다. 두 검사 모두 현재 tenancy 0.16.1을 사용하므로 결과에 해당 버전을 표시한다. |
| 출시 후보와 특정 패키지 조합 | [기존 후보 검사](./scripts/test-ecosystem-e2e.js)는 tenancy 파일만 교체한다. 연동 버전을 바꿔야 한다면 검토된 별도 잠금 파일을 쓴다. NestJS 11 조합에는 필요할 때 후보 검사 경로를 추가한다. |
| 삭제·복구와 감사 기록 | [현행 테스트](./test/ecosystem/audit-lifecycle/run.mjs)는 후보 파일과 audit-log 0.7.0, soft-delete 0.7.5를 설치한다. 새 조합을 검증할 때 설치, 동시 처리, 교차 복구 거부, 감사 기록 실패 시 롤백을 함께 확인한다. |

결과에는 검사 날짜, 정확한 패키지 버전들, Tenancy 배포 파일의 무결성 값, 실행 환경, 실패 단계와 재현 방법을 남긴다. `--strict-peer-deps` 설치와 타입 검사, 실제 동작 검사를 모두 통과한 조합만 호환 목록에 기록한다.

특정 조합에서 문제가 발견되면 다른 Nestarc 패키지 없이 최소 예제로 재현한다. Tenancy 자체의 격리 위반이나 공개 API 회귀가 확인되면 핵심 출시 중단 기준을 적용한다. 이 과정에서 실제 데이터 노출이 의심되면 [비공개 보안 신고 절차](./SECURITY.md#reporting-a-vulnerability)를 따른다.
