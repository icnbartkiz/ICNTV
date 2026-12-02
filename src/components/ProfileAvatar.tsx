import { StyleSheet, Text, View } from 'react-native';

import type { ProfileAvatar as Avatar } from '@/types/models';

export function ProfileAvatar({ avatar, size = 96 }: { avatar: Avatar; size?: number }) {
  return (
    <View
      style={[
        styles.avatar,
        { width: size, height: size, borderRadius: size * 0.22, backgroundColor: avatar.color },
      ]}
    >
      <Text style={{ fontSize: size * 0.5 }}>{avatar.emoji}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
