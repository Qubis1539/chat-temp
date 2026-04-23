import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type {
  ChatEncryptedMessage,
  ChatJoinAck,
  ChatJoinPayload,
  ChatMessage,
  ChatSendAck,
} from "./chatTypes";
import type { ChatNickname, ChatRoomName } from "./chatTypes";
import {
  createDhClientHandshake,
  createSharedKeyFromServerPublicKey,
  decryptText,
  encryptText,
} from "./chatCrypto";

type ChatConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

function isSystemMessage(
  message: ChatMessage,
): message is ChatMessage & { kind: "system" } {
  return message.kind === "system";
}

async function decryptMessage(
  message: ChatEncryptedMessage,
  sharedKey: Uint8Array,
): Promise<ChatMessage> {
  return {
    ...message,
    text: await decryptText(message.text, sharedKey),
  };
}

export function useChatSocket(backendUrl: string) {
  const socketRef = useRef<Socket | null>(null);
  const activeRoomRef = useRef<ChatRoomName | null>(null);
  const sharedKeyRef = useRef<Uint8Array | null>(null);
  const pendingHistoryRef = useRef<ChatEncryptedMessage[] | null>(null);
  const pendingMessagesRef = useRef<ChatEncryptedMessage[]>([]);

  const [status, setStatus] = useState<ChatConnectionStatus>("disconnected");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [error, setError] = useState<string | null>(null);

  const flushPendingEncryptedEvents = useCallback(async () => {
    const sharedKey = sharedKeyRef.current;
    if (!sharedKey) return;

    const pendingHistory = pendingHistoryRef.current;
    if (pendingHistory) {
      const decryptedHistory = await Promise.all(
        pendingHistory.map((item) => decryptMessage(item, sharedKey)),
      );
      setMessages(decryptedHistory);
      pendingHistoryRef.current = null;
    }

    const pendingMessages = pendingMessagesRef.current;
    if (pendingMessages.length > 0) {
      const decryptedMessages = await Promise.all(
        pendingMessages.map((item) => decryptMessage(item, sharedKey)),
      );
      setMessages((prev) => [...prev, ...decryptedMessages]);
      pendingMessagesRef.current = [];
    }
  }, []);

  const disconnect = useCallback(() => {
    const socket = socketRef.current;
    socketRef.current = null;
    activeRoomRef.current = null;
    sharedKeyRef.current = null;
    pendingHistoryRef.current = null;
    pendingMessagesRef.current = [];

    if (socket) {
      socket.removeAllListeners();
      socket.disconnect();
    }

    setStatus("disconnected");
  }, []);

  const connect = useCallback(
    (payload: { room: ChatRoomName; nickname: ChatNickname }) => {
      setError(null);

      // Если уже есть активное соединение — разрываем, чтобы не ловить дубликаты событий.
      disconnect();

      const socket = io(backendUrl, {
        autoConnect: false,
        transports: ["websocket"],
      });

      socketRef.current = socket;
      activeRoomRef.current = payload.room;
      setStatus("connecting");

      socket.on("connect", () => {
        const onJoinAck = async (ack: ChatJoinAck) => {
          if (ack.ok) {
            try {
              const sharedKey = await createSharedKeyFromServerPublicKey(
                ack.serverPublicKey,
                clientPrivateKey,
              );
              sharedKeyRef.current = sharedKey;
              await flushPendingEncryptedEvents();
              setStatus("connected");
            } catch (e) {
              setStatus("error");
              setError(
                e instanceof Error
                  ? e.message
                  : "Ошибка инициализации защищенного канала",
              );
              disconnect();
            }
          } else {
            setStatus("error");
            setError(ack.error);
          }
        };

        const { privateKey: clientPrivateKey, publicKey: clientPublicKey } =
          createDhClientHandshake();
        const joinPayload: ChatJoinPayload = {
          ...payload,
          clientPublicKey,
        };
        socket.emit("chat:join", joinPayload, onJoinAck);
      });

      socket.on("connect_error", (e) => {
        setStatus("error");
        setError(e instanceof Error ? e.message : "Ошибка подключения");
      });

      socket.on("disconnect", () => {
        setStatus("disconnected");
      });

      socket.on("chat:history", async (history: ChatEncryptedMessage[]) => {
        const sharedKey = sharedKeyRef.current;
        if (!sharedKey) {
          pendingHistoryRef.current = history;
          return;
        }

        try {
          const decryptedHistory = await Promise.all(
            history.map((item) => decryptMessage(item, sharedKey)),
          );
          setMessages(decryptedHistory);
        } catch (e) {
          setStatus("error");
          setError(
            e instanceof Error
              ? e.message
              : "Ошибка расшифровки истории сообщений",
          );
        }
      });

      socket.on("chat:message", async (message: ChatEncryptedMessage) => {
        const sharedKey = sharedKeyRef.current;
        if (!sharedKey) {
          pendingMessagesRef.current.push(message);
          return;
        }

        try {
          const decryptedMessage = await decryptMessage(message, sharedKey);
          setMessages((prev) => [...prev, decryptedMessage]);
        } catch (e) {
          setStatus("error");
          setError(
            e instanceof Error ? e.message : "Ошибка расшифровки сообщения",
          );
        }
      });

      socket.connect();
    },
    [backendUrl, disconnect, flushPendingEncryptedEvents],
  );

  const sendMessage = useCallback(
    async (text: string) => {
      const socket = socketRef.current;
      const room = activeRoomRef.current;
      const sharedKey = sharedKeyRef.current;
      if (!socket || !room || !sharedKey) return;

      try {
        const encrypted = await encryptText(text, sharedKey);
        socket.emit("chat:message", { room, encrypted }, (ack: ChatSendAck) => {
          if (!ack.ok) {
            setStatus("error");
            setError(ack.error);
          }
        });
      } catch (e) {
        setStatus("error");
        setError(e instanceof Error ? e.message : "Ошибка шифрования сообщения");
      }
    },
    [setStatus],
  );

  useEffect(() => {
    return () => disconnect();
  }, [disconnect]);

  return {
    status,
    error,
    messages,
    connect,
    disconnect,
    sendMessage,
    isSystemMessage,
  };
}
