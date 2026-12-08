/**
 * Force strictement `play-services-cast-framework` (et `play-services-cast`) à une version
 * précise dans tous les modules Gradle (`allprojects`, build.gradle racine) : empêche le `+` de react-native-google-cast
 * ou une dépendance transitive de remonter vers une version compilée avec un Kotlin plus
 * récent que celui du projet (ex. 23.0.0 / Kotlin 2.4 contre Kotlin 2.2).
 * Appliqué par EAS Build pendant la génération native (aucun prebuild local nécessaire).
 */
const { withProjectBuildGradle } = require('expo/config-plugins');

const MARKER = '// @icntv/withCastFrameworkVersion';

module.exports = function withCastFrameworkVersion(config, props = {}) {
  const version = props.version || '21.5.0';
  return withProjectBuildGradle(config, (config_) => {
    const gradle = config_.modResults;
    if (gradle.language !== 'groovy') {
      throw new Error('withCastFrameworkVersion : build.gradle Groovy attendu.');
    }
    if (gradle.contents.includes(MARKER)) return config_;
    gradle.contents += [
      '',
      MARKER,
      'allprojects {',
      '    configurations.all {',
      '        resolutionStrategy {',
      `            force "com.google.android.gms:play-services-cast-framework:${version}"`,
      `            force "com.google.android.gms:play-services-cast:${version}"`,
      '        }',
      '    }',
      '}',
      '',
    ].join('\n');
    return config_;
  });
};
