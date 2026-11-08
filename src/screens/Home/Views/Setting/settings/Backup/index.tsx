import { memo } from 'react'

import Section from '../../components/Section'
import Part from './Part'
import KMusicBackup from './KMusicBackup'
// import MaxCache from './MaxCache'

export default memo(() => {
  return (
    <Section>
      <Part />
      <KMusicBackup />
      {/* <MaxCache /> */}
    </Section>
  )
})
