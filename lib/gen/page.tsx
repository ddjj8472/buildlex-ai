import type { Metadata } from "next";
import GenerateDashboard from "@/components/gen/GenerateDashboard";

export const metadata: Metadata = {
  title: "생성형 설계 · BuildLex AI",
  description: "IFC 파일 없이 문장만으로 건폐율·용적률·정북 일조·주차·조경·피난 기준을 만족하는 설계안(IFC)을 만들고, BIM 법규검토 엔진으로 자동 검증합니다.",
};

export default function Page() {
  return <GenerateDashboard />;
}
