import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { colors } from "@/styles/theme";
import { setupWebDocument } from "@/styles/web-document";

setupWebDocument();

export default function RootLayout() {
  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.canvas },
          headerShadowVisible: false,
          headerTintColor: colors.ink,
          headerTitleStyle: { fontWeight: "600", fontSize: 17 },
          contentStyle: { backgroundColor: colors.canvas },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        {/* 본문 제목 '가족연금계획'이 화면의 제목이다. 헤더 글자 '로그인'은 빈 문자열로 비운다(주 버튼이 이미 '로그인'). 함수형 headerTitle 은 쓰지 않는다 — 안드로이드에서 뒤로 가기 보존 조건이 꺼진다. title 은 남긴다. */}
        <Stack.Screen name="login" options={{ title: "로그인", headerTitle: "" }} />
        <Stack.Screen name="signup" options={{ title: "회원가입" }} />
        <Stack.Screen name="add-holding" options={{ title: "종목 추가" }} />
        <Stack.Screen name="record-purchase" options={{ title: "매수 기록 추가" }} />
        <Stack.Screen name="record-dividend" options={{ title: "배당 수령 기록 추가" }} />
        <Stack.Screen name="pension-goal" options={{ title: "은퇴 목표 입력" }} />
        <Stack.Screen name="pension-source" options={{ title: "연금 소득원" }} />
        <Stack.Screen name="pension-accounts" options={{ title: "연금 계좌 등록" }} />
        <Stack.Screen name="delete-account" options={{ title: "계정 삭제" }} />
      </Stack>
    </>
  );
}
