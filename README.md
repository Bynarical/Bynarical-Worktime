# Bynarical Worktime 🕒

코어타임 근무제 · 위치 기반 근태 · 연차(반반차) 관리 앱.
Expo(React Native) 기반으로 **웹 + iOS + Android** 를 하나의 코드베이스로 지원합니다.

> 이전 `Bynarical-Attendance`(위치 기반 출퇴근)를 근로계약서 **제4조(코어타임)** · **제6조(연차·반반차)** 에 맞춰 재구축·확장한 v2.

## 주요 기능

### 근태 (제4조 · 코어타임 근무제)
- **코어타임 10:00–16:00** 필수 근무, **휴게 12:00–13:00** 자동 제외
- **출근 시각 선택**: 07:00~10:00, 30분 단위(00/30) — 계약서 3항
- **예상 퇴근 시각 자동 계산**: 출근 + 소정근로 8시간 + 휴게 1시간
- **실근로 = 실제 출근시각부터(분 단위)**: 30분 단위 적용 출근은 퇴근 가능 시각만 정하고,
  실근로·근로부족/초과·근태 점수는 실제 출퇴근 시각으로 계산(8:45 출근 → 적용 9:00, 실근로는 8:45부터)
- **GPS 반경 검증** 출퇴근, **출장 모드**(반경 검증 생략)
- **출장 구간 선택**: 종일 / 오전만 / 오후만 — 반나절 출장이면 나머지 반나절은 평소 근무
- **출장 인정(관리자 승인)**: 승인한 출장은 그 구간만큼(종일 8h · 오전/오후 4h) 근로시간으로 인정해
  근로부족·조기퇴근·코어타임 미충족 판정에서 제외. 인정은 소정근로를 넘지 않음(초과근무로 부풀지 않음).
  관리자는 [승인] 탭의 *출장 인정 대기* 목록이나 직원 근태 수정 화면에서 출장을 추가·변경·인정할 수 있음
- 실시간 근무시간, 진행률, 휴게시간 안내
- 자동 판정: **지각 / 코어타임 미충족 / 조기퇴근 / 근로부족 / 초과근무 / 퇴근 미기록** (계약서 6~8항)
- **월별 집계** + **주간 전자서명 확인**(제4조 7항)
- **무결성 해시 체인**(각 기록·서명이 이전 해시에 연결) · **CSV 내보내기**

### 연차 (제6조 · 반반차)
- **2시간 단위 분할 사용**: 2h(반반차) / 4h(반차) / 6h / 8h(종일)
- 오전(늦게 출근) · 오후(일찍 퇴근) · 종일 · 직접 지정
- **근로기준법 기반 자동 발생**: 입사 1년 미만 월 1일(최대 11일), 1년 이상 15일 + 근속 가산(상한 25일)
- **선사용 금지 검증**(발생 범위 내에서만 신청)
- **신청 → 관리자 승인/반려** 워크플로 + 잔액 실시간 반영
- 연차 사용일은 그날 소정근로가 자동 감소

### 관리자
- 관리자 비밀번호(해시 저장) 잠금
- 근무 정책 편집(코어타임/휴게/출근단위/소정근로), 연차 정책(기본/상한 일수)
- 연차 승인·반려, 연차 수동 가감

### 통근 (🚇 지하철)
- **집·직장 근처 역 자동 탐색**(전국 도시철도 좌표 번들 · 오프라인 동작)
- **시간표 조회**: 요일(평일/토/일)·방향별 **첫차/막차**, 기준 시각(지금·출근·퇴근) 이후 다가오는 열차
- 국토교통부(TAGO) 공공데이터를 **Supabase Edge Function으로 프록시**(서비스키 비노출), 30일 캐시
- 집(출발지)은 각자 입력하며 **기기에만 로컬 저장** — 설정·배포는 [`docs/subway-commute.md`](./docs/subway-commute.md)

### 저장/동기화
- 오프라인 우선(localStorage/AsyncStorage), 온라인 시 **Google Apps Script + Sheets** 동기화
- 서버 없이도 완전 동작 (백엔드 설정은 [`server/README.md`](./server/README.md))

## 개발

```bash
npm install
npm run web       # 웹 개발 서버 (http://localhost:8081)
npm run ios       # iOS 시뮬레이터
npm run android   # Android 에뮬레이터
npm run typecheck # 타입 체크
npm run db:status # Supabase 마이그레이션 적용 상태
npm run db:migrate # 대기 중인 supabase/*.sql 적용 (Supabase CLI 로그인 필요)
```

DB 스키마 변경은 `supabase/`에 `.sql`을 추가하고 `scripts/db-migrate.mjs`의 목록 끝에 등록하면
`deploy:web` 때 자동 적용됩니다 — 자세한 내용은 [`supabase/README.md`](./supabase/README.md#마이그레이션-자동-적용).

## 웹 배포 (GitHub Pages)

```bash
npm run export:web   # dist/ 에 정적 웹 빌드(SPA) + .nojekyll·404.html 생성
npm run deploy:web   # DB 마이그레이션 적용 → gh-pages 브랜치로 푸시
```

배포 전 변경사항을 먼저 커밋해야 한다 — gh-pages 커밋 메시지에 그 커밋 해시를 남기기 때문이다.
(급하면 `npm run deploy:web -- --allow-dirty`)

`.nojekyll`과 `404.html`은 `expo export`가 만들지 않지만 둘 다 필수라
[`scripts/postexport-web.mjs`](./scripts/postexport-web.mjs)가 채운다 — `.nojekyll`이 없으면
Jekyll이 `_expo/`를 무시해 번들이 404가 나고, `404.html`이 없으면 딥링크가 깨진다.

## 구조

```
app/                라우트 (expo-router)
  (auth)/login      로그인/계정등록
  (tabs)/index      오늘(출퇴근)
  (tabs)/history    이력·집계·주간서명
  (tabs)/leave      연차 잔액·신청·승인
  (tabs)/commute    집·직장 근처 역·지하철 시간표
  (tabs)/settings   프로필·근무지·정책·동기화
lib/                도메인 로직
  config, types, storage, time, hash, geo, backend, store, theme, csv
  attendance.ts     코어타임·휴게·근로시간·플래그·집계
  leave.ts          연차 발생·잔액·검증(반반차)
  subway.ts         근처 역·지하철 시간표·집 위치
assets/subway/      전국 역 좌표 번들(stations.json)
scripts/            build-stations.mjs (역 데이터 재생성)
                    postexport-web.mjs · deploy-web.mjs (웹 빌드 마감·gh-pages 배포)
components/ui.tsx   재사용 UI
server/Code.gs      Google Apps Script 백엔드
supabase/functions/subway-timetable  TAGO 시간표 프록시
```

## 기술 스택
Expo SDK 57 · React Native 0.86 · React 19 · expo-router · TypeScript · expo-location · AsyncStorage

---
데이터는 기본적으로 기기에 저장되며, 설정 시 회사 Google Sheets로 동기화됩니다.
