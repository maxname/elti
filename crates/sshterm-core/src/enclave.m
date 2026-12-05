// Keychain items are permanent, device-only and invalidated if biometric enrolment changes.
#import <Foundation/Foundation.h>
#import <Security/Security.h>

static NSData *tag(const char *id) {
    return [[@"org.elti.ssh." stringByAppendingString:[NSString stringWithUTF8String:id]] dataUsingEncoding:NSUTF8StringEncoding];
}
static NSDictionary *query(const char *id) {
    return @{(__bridge id)kSecClass: (__bridge id)kSecClassKey,
             (__bridge id)kSecAttrKeyClass: (__bridge id)kSecAttrKeyClassPrivate,
             (__bridge id)kSecAttrApplicationTag: tag(id),
             (__bridge id)kSecUseDataProtectionKeychain: @YES};
}
int elti_enclave_create(const char *id, uint8_t *out) {
    @autoreleasepool {
        SecAccessControlRef acl = SecAccessControlCreateWithFlags(NULL, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                kSecAccessControlPrivateKeyUsage | kSecAccessControlBiometryCurrentSet, NULL);
        if (!acl) return 0;
        NSDictionary *attrs = @{(__bridge id)kSecAttrKeyType: (__bridge id)kSecAttrKeyTypeECSECPrimeRandom,
              (__bridge id)kSecAttrKeySizeInBits: @256,
              (__bridge id)kSecAttrTokenID: (__bridge id)kSecAttrTokenIDSecureEnclave,
              (__bridge id)kSecUseDataProtectionKeychain: @YES,
              (__bridge id)kSecPrivateKeyAttrs: @{
                    (__bridge id)kSecAttrIsPermanent: @YES, (__bridge id)kSecAttrApplicationTag: tag(id),
                    (__bridge id)kSecAttrAccessControl: CFBridgingRelease(acl)}};
        SecKeyRef key = SecKeyCreateRandomKey((__bridge CFDictionaryRef)attrs, NULL);
        if (!key) return 0;
        SecKeyRef public = SecKeyCopyPublicKey(key);
        NSData *bytes = public ? CFBridgingRelease(SecKeyCopyExternalRepresentation(public, NULL)) : nil;
        if (public) CFRelease(public);
        CFRelease(key);
        if (bytes.length != 65) { SecItemDelete((__bridge CFDictionaryRef)query(id)); return 0; }
        memcpy(out, bytes.bytes, 65);
        return 1;
    }
}
size_t elti_enclave_sign(const char *id, const uint8_t *data, size_t len, uint8_t *out) {
    @autoreleasepool {
        NSMutableDictionary *q = [query(id) mutableCopy];
        q[(__bridge id)kSecReturnRef] = @YES;
        CFTypeRef key = NULL;
        if (SecItemCopyMatching((__bridge CFDictionaryRef)q, &key) != errSecSuccess) return 0;
        NSData *message = [NSData dataWithBytes:data length:len];
        NSData *signature = CFBridgingRelease(SecKeyCreateSignature((SecKeyRef)key,
                kSecKeyAlgorithmECDSASignatureMessageX962SHA256, (__bridge CFDataRef)message, NULL));
        CFRelease(key);
        if (!signature.length || signature.length > 72) return 0;
        memcpy(out, signature.bytes, signature.length);
        return signature.length;
    }
}
void elti_enclave_delete(const char *id) {
    @autoreleasepool { SecItemDelete((__bridge CFDictionaryRef)query(id)); }
}
