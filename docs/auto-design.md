# 자동설계 — IFC 없이 말과 대지로 법규 안의 매스 만들기

교수 피드백 "IFC 파일이 없으면? 생성형으로, 법규를 피하는 방향까지, 말로만으로도"에 대한 구현입니다.
BIM 검토 화면(`/bim`)의 **3. IFC가 없으면 — 자동설계**에서 씁니다.

## 흐름

```
대지(필지 조회 또는 가로·세로) + 요구사항 한 줄
   │  ① 요구사항 해석 — 규칙 해석 + 언어 모델 1회(값만 고름)            lib/design/brief.ts · /api/design/brief
   ▼
법규 한도 — 검토 엔진과 같은 조문·조례 파서                          lib/design/limits.ts · /api/design/limits
   │  건폐율·용적률(조례), 정북 일조(제86조①·조례), 채광 일조(제86조③),
   │  조경(조례), 주차(주택건설기준 제27조), 다세대 정의(별표 1), 지구단위계획·고도지구
   ▼
② 법규 가능 영역(envelope) → ③ 매스 대안 3개                          lib/design/generate.ts (브라우저, 결정론 코드)
   │  대지 안의 공지 → 층 윗면 높이마다 정북 사선으로 자르기 → 건폐율·용적률·660㎡·4개 층
   │  A 계단식(사선 맞춤) · B 정형 매스 · C 일조·조경 여유형
   │  코어(2경간 계단, 단높이 ≤17cm·단너비 26cm·유효너비 1.2m), 세대 구획, 주차(도로 직각주차),
   │  조경(도로에서 먼 공지), 필로티·부분 필로티, 테라스·옥상 난간 1.2m
   ▼
④ IFC4 작성 (Revit 내보내기와 같은 구조 + BuildLex_KR 속성)            lib/design/ifc-write.ts
   ▼
⑤ 업로드 IFC와 똑같이 다시 검토 → 부적합이면 조정해서 다시 생성(최대 3회)   DesignPanel → ifc-worker → /api/bim/check
   ▼
대안 카드(지표·한계·검토 결과) → "3D로 열어 검토" · IFC 다운로드(Revit에서 열기)
```

## 설계 원칙과 근거

| 원칙 | 근거 |
|---|---|
| 언어 모델은 요구사항 해석만, 좌표·법규 계산은 결정론 코드 | Text2BIM(TUM, 2024): LLM 에이전트가 BIM을 만들되 규칙 기반 모델 체커로 오류를 고치게 함. 국내 실험 "Building"도 AI는 조닝·비율만 정하고 좌표는 알고리즘이 계산해 기하 오류를 구조적으로 막음 |
| 생성 → 검증 → 수정 반복 | Fuchs·Li·Du·Borrmann, *An Agent Harness with Integrated Compliance Checking for Generative Design*: 생성·법규 검사·수정을 한 환경의 루프로 묶을 때 결함이 고쳐짐 |
| 법규 가능 영역(envelope)을 먼저 만들고 그 안에 매스 | Autodesk Forma + Zoneomics(용도지역 반응형 3D envelope), NYC Parametric Zoning Tool, 미국 특허 US10818082(zoning envelope 생성). 국내: 일조권 사선이 중소형 대지의 건축가능공간을 크게 줄이고 대지 형상·정북 각도·남측 깊이에 따라 달라진다는 연구(최창규) |
| 대안 여러 개를 같은 지표로 비교 | TestFit(건폐율·용적률·주차·세대 구성을 한 모델에서 대안 비교), Forma(지표로 대안 순위) |
| 한국 법규 항목 | 텐일레븐 빌드잇(용적률·인동거리·채광사선·정북일조·대지 안의 공지로 시뮬레이션, LH 활용), 스페이스워크 랜드북(필지 → 법규 부합 최적 매스 + 사업성) |
| 국가 IFC 속성으로 자동 검토 | 싱가포르 CORENET X(IFC-SG) — 우리 `BuildLex_KR` 속성 세트 |

우리 시스템의 차별점: 상용 도구는 생성만 하고 검토는 따로지만, 여기서는 **생성한 모델을 업로드 IFC와 같은 리더·같은 규칙으로 다시 판정**하고, 한도도 같은 조문 파서로 정합니다. 그래서 "생성 기준"과 "검토 기준"이 어긋나지 않습니다.

## 검증 결과 (tests/design.test.ts)

다섯 가지 조건 × 대안 3개 = 15개 모델을 생성해 IFC로 쓰고, web-ifc로 다시 읽어 BIM 검토를 돌렸습니다.

| 대지 | 결과 |
|---|---|
| 18×20m, 남측 도로, 서울 강남구, 1층 필로티 | 3개 모두 부적합 0 |
| 15×22m, 북측 도로, 용인시 | 3개 모두 부적합 0 |
| 부정형 사각형, 두 면 도로, 1층 근생 | 3개 모두 부적합 0 |
| 18×20m, 지역 미지정, 5층 요청, 투룸 45㎡ | 3개 모두 부적합 0 (조경은 조례 위임이라 확인 필요) |
| 준주거 근생 6층 | 3개 모두 부적합 0 |

생성기가 맡는 규칙(건폐율·용적률·접도·조경·정북 일조·보행거리·직통계단·계단 너비·단·계단참·난간·반자높이·채광창·옥상 난간·주출입구·주차구획)은 전부 적합이고, 생성기가 계산한 건축면적과 리더가 다시 잰 건축면적이 3% 안에서 맞습니다.

## 한계

- 매스·코어·세대 구획 수준의 기획설계입니다. 세대 내부 실 배치, 승강기, 지하층은 만들지 않습니다.
- 대지 안의 공지는 도로 쪽·인접 대지 쪽 1m로 둡니다(별표 2 범위 안 조례 값 확인 필요). 1m 이상이면 다세대주택은 채광 일조(제86조③1)에서 제외됩니다.
- 정북 일조의 도로·공원 완화(제86조⑥)는 검토 규칙과 맞추려고 적용하지 않습니다(더 엄격한 쪽).
- 주차 9대 이상은 별도 차로가 필요할 수 있습니다(경고 표시).
- 근린생활시설 주차 기준(시설면적 200㎡당 1대)은 내장 기준표 값이라 원문 대조가 필요합니다.

## 참고

- Du et al., Text2BIM — https://arxiv.org/abs/2408.08054
- Fuchs, Li, Du, Borrmann, Agent Harness with Integrated Compliance Checking for Generative Design — https://www.taylorfrancis.com/chapters/oa-edit/10.1201/9781042025374-6/agent-harness-integrated-compliance-checking-generative-design-fuchs-li-du-borrmann
- Autodesk × Zoneomics, zoning-responsive building envelopes in Forma — https://www.autodesk.com/blogs/design-with-forma/autodesk-and-zoneomics-partner-to-bring-zoning-responsive-building-envelopes-to-forma/
- TestFit Site Solver — https://www.testfit.io/generative-design
- Archistar — https://www.archistar.ai/for-architects/page/10
- 텐일레븐 빌드잇 — https://www.venturesquare.net/950494/
- 스페이스워크 랜드북 — https://news.bizwatch.co.kr/article/real_estate/2019/05/10/0016
- 최창규, 개발에 있어 일조권사선제한의 영향력 해석 — https://accesson.kr/kaser/assets/pdf/30124/journal-0-22-136.pdf
- 김동욱 외, 건축 매스생성 자동화를 위한 지구단위계획 데이터 통합화 — https://koreascience.or.kr/article/JAKO202328447216268.pub
- "Building" 대지 설계(국내 AI 기획설계 실험) — https://brunch.co.kr/@seawolf/150
- US10818082, parametrically creating an optimal 3D building structure — https://patents.google.com/patent/US10818082
