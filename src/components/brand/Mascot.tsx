import avatar from '../../assets/brand/cat-avatar.png'
import welcome from '../../assets/brand/cat-welcome.png'
import styles from './Mascot.module.css'

export const MascotAvatar = ({ size }: { size: number }) => (
  <img className={styles.avatar} src={avatar} width={size} height={size} alt="" />
)

export const MascotIllustration = () => (
  <span className={styles.illustration} aria-hidden="true">
    <img className={styles.art} src={welcome} alt="" />
  </span>
)
