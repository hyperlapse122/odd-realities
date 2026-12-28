require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'EvenLc3'
  s.version        = package['version']
  s.summary        = 'Even G2 LC3 to PCM Expo module'
  s.description    = package['description']
  # Wrapper license matches package.json. Vendored cpp/liblc3 stays Apache-2.0 (cpp/liblc3/LICENSE).
  s.license        = { :type => package['license'] }
  s.author         = package['author']
  s.homepage       = package['homepage']
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { :git => 'https://github.com/hyperlapse122/odd-realities.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = 'ios/**/*.{h,m,swift}', 'cpp/**/*.{c,h}'
  s.public_header_files = 'cpp/even_lc3.h'
  s.private_header_files = 'cpp/liblc3/**/*.h'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'OTHER_CFLAGS' => '$(inherited) -ffp-contract=off -U__ARM_NEON',
    'HEADER_SEARCH_PATHS' => "$(inherited) \"${PODS_TARGET_SRCROOT}/cpp\" \"${PODS_TARGET_SRCROOT}/cpp/liblc3\""
  }
end
