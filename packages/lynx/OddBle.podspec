Pod::Spec.new do |s|
  s.name = 'OddBle'
  s.version = '0.1.0-next.0'
  s.summary = 'CoreBluetooth Lynx transport for Odd Realities'
  s.homepage = 'https://github.com/hyperlapse122/odd-realities'
  s.license = { :type => 'Apache-2.0', :file => 'LICENSE' }
  s.author = 'Odd Realities contributors'
  s.source = { :git => 'https://github.com/hyperlapse122/odd-realities.git', :tag => s.version.to_s }
  s.platform = :ios, '13.0'
  s.source_files = 'ios/**/*.{h,m}'
  s.frameworks = 'CoreBluetooth'
  s.dependency 'Lynx/Framework', '4.3.0'
end
