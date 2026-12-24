import { router } from 'expo-router';
import React from 'react';
import { Btn, Card, H, Row, Screen, Stat, T } from '../../components/ui/kit';
import { useAuth } from '../../hooks/useAuth';

export default function Profile() {
  const { user, signOut } = useAuth();
  return (
    <Screen title="Profile">
      <Card style={{ maxWidth: 520, width: '100%', alignSelf: 'center' }}>
        <H>{user?.full_name}</H><T soft>{user?.email}</T><T>{user?.phone_number} · {user?.gender}</T>
        <Row style={{ gap: 24 }}><Stat value={String(user?.rides_taken ?? 0)} label="rides taken" /><Stat value={String(user?.rides_given ?? 0)} label="rides given" /></Row>
        <Btn kind="plain" title="Sign out" onPress={async () => { await signOut(); router.replace('/(auth)/login'); }} />
      </Card>
    </Screen>
  );
}
