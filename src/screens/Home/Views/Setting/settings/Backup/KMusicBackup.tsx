import { memo, useCallback } from 'react'
import { View } from 'react-native'

import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { createStyle, toast } from '@/utils/tools'
import { designSpacing } from '@/theme/DesignTokens'
import { selectFile, shareFile, temporaryDirectoryPath } from '@/utils/fs'
import { log } from '@/utils/log'
import {
  KMUSIC_BACKUP_FILE_NAME,
  exportKMusicBackupToFile,
  importKMusicBackupFromFile,
} from '@/utils/kMusicBackup'
import Button from '../../components/Button'
import SubTitle from '../../components/SubTitle'

/**
 * KMusic 备份（KMusic-Backup.json）导入 / 导出。
 *
 * 单独一块放在「备份与恢复」里，与落雪原生备份并存：
 *   - 原生备份：全量快照（含设置、自定义源），只给落雪自己用；
 *   - KMusic 备份：跨 App 迁移（落雪 ⇄ KMusic）。
 */
export default memo(() => {
  const t = useI18n()
  const theme = useTheme()

  const handleExport = useCallback(() => {
    const filePath = `${temporaryDirectoryPath}/${KMUSIC_BACKUP_FILE_NAME}`
    toast(t('setting_backup_kmusic_exporting'))
    void exportKMusicBackupToFile(filePath)
      .then(async() => { await shareFile(filePath) })
      .then(() => { toast(t('setting_backup_kmusic_export_success')) })
      .catch((err: any) => {
        if (err?.code === 'picker_cancelled') return
        log.error(err)
        toast(`${t('setting_backup_kmusic_export_failed')}: ${err?.message ?? ''}`, 'long')
      })
  }, [t])

  const handleImport = useCallback(() => {
    // 每一步都给反馈：文件选择器在某些签名/模态叠层下会静默卡住，
    // 「点了没反应」时至少能看到卡在哪一步。
    toast(t('setting_backup_kmusic_import_reading'))
    void selectFile({ extTypes: ['json'] })
      .then(async(res) => {
        if (!res?.data) {
          toast(t('setting_backup_kmusic_import_no_file'), 'long')
          return
        }
        toast(t('setting_backup_kmusic_import_parsing'))
        const result = await importKMusicBackupFromFile(res.data)
        if (!result.playlistCount && !result.songCount && !result.historyCount && !result.statsImported) {
          toast(t('setting_backup_kmusic_import_empty'), 'long')
          return
        }
        toast(t('setting_backup_kmusic_import_success', {
          playlistCount: result.playlistCount,
          songCount: result.songCount,
          historyCount: result.historyCount,
        }), 'long')
        if (result.statsImported) {
          setTimeout(() => { toast(t('setting_backup_kmusic_import_stats')) }, 800)
        }
      })
      .catch((err: any) => {
        if (err?.code === 'picker_cancelled') return
        log.error(err)
        toast(`${t('setting_backup_kmusic_import_failed')}: ${err?.message ?? ''}`, 'long')
      })
  }, [t])

  return (
    <SubTitle title={t('setting_backup_kmusic_title')}>
      <View style={styles.list}>
        <Button onPress={handleImport}>{t('setting_backup_kmusic_import')}</Button>
        <Button onPress={handleExport}>{t('setting_backup_kmusic_export')}</Button>
      </View>
      <Text style={styles.tip} size={12} color={theme['c-font-label']}>
        {t('setting_backup_kmusic_tip')}
      </Text>
    </SubTitle>
  )
})

const styles = createStyle({
  list: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    paddingLeft: designSpacing.md,
    marginTop: designSpacing.xs,
  },
  tip: {
    marginTop: designSpacing.sm,
    paddingLeft: designSpacing.md,
    paddingRight: designSpacing.md,
  },
})
