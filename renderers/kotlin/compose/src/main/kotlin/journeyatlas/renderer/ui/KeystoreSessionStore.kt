package journeyatlas.renderer.ui

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import journeyatlas.renderer.SessionStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * Keeps the session's token in the app's own files, encrypted with a key that never leaves the
 * Android Keystore, and out of backups. Where the key cannot be made or read, such as after the
 * device was restored or in a test on the JVM, the token lasts only as long as the app runs, and the
 * person signs in again. Make one for the app, not one for each screen.
 */
public class KeystoreSessionStore(context: Context, private val name: String = "journey-atlas-session") : SessionStore {
    private val file = File(context.applicationContext.noBackupFilesDir, name)
    private val lock = Mutex()
    private var loaded = false
    private var token: String? = null

    override suspend fun token(): String? = lock.withLock {
        if (!loaded) {
            token = withContext(Dispatchers.IO) { runCatching { read() }.getOrNull() }
            loaded = true
        }
        token
    }

    override suspend fun save(token: String?): Unit = lock.withLock {
        this.token = token
        loaded = true
        withContext(Dispatchers.IO) {
            // A token that could not be written must not leave the one before it to be read later.
            if (token == null || runCatching { write(token) }.isFailure) file.delete()
        }
    }

    private fun read(): String? {
        if (!file.exists()) return null
        val sealed = file.readBytes()
        val cipher = Cipher.getInstance(CIPHER)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, sealed, 0, IV_BYTES))
        return cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES).decodeToString()
    }

    private fun write(token: String) {
        val cipher = Cipher.getInstance(CIPHER)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        file.writeBytes(cipher.iv + cipher.doFinal(token.encodeToByteArray()))
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (store.getKey(name, null) as? SecretKey)?.let { return it }
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val spec = KeyGenParameterSpec.Builder(name, purposes)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply { init(spec) }.generateKey()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val CIPHER = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
    }
}
