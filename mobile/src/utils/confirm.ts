import { Alert } from "react-native";

export type ConfirmOptions = {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => void;
};

/** 되돌릴 수 없는 동작 전에 확인을 받는다. 네이티브는 Alert(취소/확인 버튼). 웹은 confirm.web.ts 가 대신 쓰인다. */
/** 확인 버튼 하나만 있는 안내. 되돌릴 수 없는 일이 이미 일어났음을 한 번 알릴 때 쓴다. 웹은 confirm.web.ts. */
export function notice(title: string, message: string): void {
  Alert.alert(title, message, [{ text: "확인" }]);
}

export function confirmDestructive({ title, message, confirmText, onConfirm }: ConfirmOptions): void {
  Alert.alert(title, message, [
    { text: "취소", style: "cancel" },
    { text: confirmText, style: "destructive", onPress: onConfirm },
  ]);
}
